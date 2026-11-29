import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { 
  Play, Pause, Volume2, VolumeX, Mic2, MicOff, Share2, Copy, Check, 
  ExternalLink, Sparkles, Globe, Loader2, Music2, AlertCircle, RotateCcw, Clock
} from 'lucide-react';
import { MattLabLogo } from './MattLabLogo';
import { parseLrc, formatPlainLyrics } from '../utils/lyrics';

const formatTime = (seconds) => {
  if (!seconds || isNaN(seconds) || seconds < 0) return '0:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
};

export const PublicSharePlayer = ({ shareToken, onOpenApp }) => {
  const [track, setTrack] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState(null);
  const [isExpired, setIsExpired] = useState(false);

  // Playback States
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [isLooping, setIsLooping] = useState(false);
  const [hasCopied, setHasCopied] = useState(false);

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
  const lyricsContainerRef = useRef(null);
  const activeLineRef = useRef(null);
  const userScrollTimeoutRef = useRef(null);
  const isLoopingRef = useRef(isLooping);
  const karaokePollTimerRef = useRef(null);

  // Pre-instantiate dual audio elements for instant zero-pause stem crossfading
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

  // 1. Fetch Shared Track Metadata
  useEffect(() => {
    if (!shareToken) {
      setError('Invalid share link.');
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    setError(null);
    setIsExpired(false);

    fetch(`/api/public/share/${shareToken}`)
      .then(async (res) => {
        if (res.status === 410) {
          setIsExpired(true);
          const data = await res.json().catch(() => ({}));
          throw new Error(data.detail || 'This share link has expired.');
        }
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.detail || 'This shared link does not exist or has been revoked.');
        }
        return res.json();
      })
      .then((data) => {
        setTrack(data);
        if (data.duration_seconds) {
          setDuration(data.duration_seconds);
        }
      })
      .catch((err) => {
        console.error('[PublicPlayer] Fetch error:', err);
        setError(err.message);
      })
      .finally(() => {
        setIsLoading(false);
      });
  }, [shareToken]);

  // 2. Fetch Lyrics if available
  useEffect(() => {
    if (track?.has_lyrics && shareToken) {
      fetch(`/api/public/lyrics/${shareToken}`)
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (data && (data.syncedLyrics || data.plainLyrics || data.synced_lyrics || data.plain_lyrics)) {
            setLyrics(data);
          }
        })
        .catch(() => {});
    }
  }, [track?.has_lyrics, shareToken]);

  // Sync loop setting to both audio elements
  useEffect(() => {
    isLoopingRef.current = isLooping;
    if (audioRef.current) audioRef.current.loop = isLooping;
    if (standbyAudioRef.current) standbyAudioRef.current.loop = isLooping;
  }, [isLooping]);

  // Sync volume setting to active audio element
  useEffect(() => {
    volumeRef.current = volume;
    isMutedRef.current = isMuted;
    const effectiveVol = isMuted ? 0 : volume;
    if (audioRef.current && !isCrossfadingRef.current) {
      audioRef.current.volume = effectiveVol;
    }
  }, [volume, isMuted]);

  // Clean up polling timer & crossfade on unmount
  useEffect(() => {
    return () => {
      if (karaokePollTimerRef.current) {
        clearInterval(karaokePollTimerRef.current);
      }
      if (crossfadeTimerRef.current) {
        cancelAnimationFrame(crossfadeTimerRef.current);
      }
    };
  }, []);

  // 3. Audio Setup and Event Listeners (Dual Pipeline)
  useEffect(() => {
    if (!track?.stream_url) return;

    const currentAudio = audioRef.current;
    const standbyAudio = standbyAudioRef.current;
    if (!currentAudio || !standbyAudio) return;

    currentAudio.src = track.stream_url;
    currentAudio.preload = 'metadata';
    currentAudio.loop = isLoopingRef.current;
    currentAudio.volume = isMutedRef.current ? 0 : volumeRef.current;

    // Pre-buffer alternate stem into standbyAudio so toggle is instantaneous
    const instrumentalUrl = `/api/public/karaoke/${shareToken}/stream/instrumental`;
    if (track.has_karaoke) {
      standbyAudio.src = instrumentalUrl;
      standbyAudio.preload = 'auto';
      standbyAudio.volume = 0;
      standbyAudio.loop = isLoopingRef.current;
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
      setIsPlaying(false);
      setCurrentTime(0);
      if (isLoopingRef.current) {
        e.target.play().catch(() => {});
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

    // Lock Screen / MediaSession controls
    if ('mediaSession' in navigator && track) {
      try {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: track.title,
          artist: track.artist_name,
          album: track.album_title,
          artwork: [
            { src: track.cover_url, sizes: '512x512', type: 'image/jpeg' },
          ],
        });
        navigator.mediaSession.setActionHandler('play', () => audioRef.current?.play());
        navigator.mediaSession.setActionHandler('pause', () => audioRef.current?.pause());
        navigator.mediaSession.setActionHandler('seekto', (details) => {
          if (details.seekTime != null && audioRef.current) {
            audioRef.current.currentTime = details.seekTime;
          }
        });
      } catch (_) {}
    }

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
      if (crossfadeTimerRef.current) {
        cancelAnimationFrame(crossfadeTimerRef.current);
      }
    };
  }, [track?.stream_url, track?.has_karaoke, shareToken]);

  // 4. Equal-Power Seamless Crossfade Engine
  const crossfadeToSource = useCallback((targetSrc, targetMode) => {
    const currentAudio = audioRef.current;
    const standbyAudio = standbyAudioRef.current;
    if (!currentAudio || !standbyAudio) return;

    const baseVolume = isMutedRef.current ? 0 : volumeRef.current;
    const wasPlaying = !currentAudio.paused;
    const currentTimeSnapshot = currentAudio.currentTime;

    // If audio is paused, switch directly without crossfade
    if (!wasPlaying) {
      setIsKaraokeMode(targetMode);
      currentAudio.src = targetSrc;
      currentAudio.currentTime = currentTimeSnapshot;
      return;
    }

    // Cancel any running crossfade
    if (crossfadeTimerRef.current) {
      cancelAnimationFrame(crossfadeTimerRef.current);
      crossfadeTimerRef.current = null;
    }

    isCrossfadingRef.current = true;
    setIsKaraokeMode(targetMode);

    // If standbyAudio already has targetSrc, don't re-assign or call load() which flushes buffer!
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

    // Fallback if standby buffering stalls > 1000ms
    const fallbackTimer = setTimeout(() => {
      if (isHandled) return;
      isHandled = true;
      try {
        const targetTime = currentAudio.currentTime || currentTimeSnapshot;
        currentAudio.src = targetSrc;
        currentAudio.currentTime = targetTime;
        currentAudio.volume = baseVolume;
        if (wasPlaying) {
          currentAudio.play().catch(() => {});
        }
      } catch (err) {
        console.warn('[Karaoke] Fallback stream swap failed:', err);
      } finally {
        standbyAudio.pause();
        standbyAudio.volume = 0;
        isCrossfadingRef.current = false;
        if (crossfadeTimerRef.current) {
          cancelAnimationFrame(crossfadeTimerRef.current);
          crossfadeTimerRef.current = null;
        }
      }
    }, 1000);

    const cleanupFallback = () => {
      clearTimeout(fallbackTimer);
    };

    const beginCrossfade = () => {
      if (isHandled) return;
      isHandled = true;
      cleanupFallback();

      const durationMs = 260;
      const startTime = performance.now();

      const crossfadeStep = (now) => {
        const elapsed = now - startTime;
        const progress = Math.min(1, Math.max(0, elapsed / durationMs));

        // Equal-power crossfade curve: constant perceived loudness
        const outFactor = Math.cos(progress * 0.5 * Math.PI);
        const inFactor = Math.sin(progress * 0.5 * Math.PI);

        currentAudio.volume = Math.max(0, Math.min(1, baseVolume * outFactor));
        standbyAudio.volume = Math.max(0, Math.min(1, baseVolume * inFactor));

        if (progress < 1) {
          crossfadeTimerRef.current = requestAnimationFrame(crossfadeStep);
        } else {
          // Crossfade completed
          currentAudio.pause();
          currentAudio.volume = 0;
          standbyAudio.volume = baseVolume;

          // Swap active audio reference
          audioRef.current = standbyAudio;
          standbyAudioRef.current = currentAudio;

          // Preload the return source into the new standbyAudio so toggling back is instant
          const returnSrc = targetMode ? track.stream_url : `/api/public/karaoke/${shareToken}/stream/instrumental`;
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
      } catch (err) {
        console.warn('Standby audio playback failed, falling back to direct swap:', err);
        cleanupFallback();
        isHandled = true;
        try {
          const targetTime = currentAudio.currentTime || currentTimeSnapshot;
          currentAudio.src = targetSrc;
          currentAudio.currentTime = targetTime;
          currentAudio.volume = baseVolume;
          if (wasPlaying) {
            currentAudio.play().catch(() => {});
          }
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
  }, [track?.stream_url, shareToken]);

  // 5. Karaoke Mode Toggle Handler
  const toggleKaraoke = async () => {
    if (!track || !shareToken) return;

    if (isKaraokeMode) {
      // Turn Karaoke OFF -> smooth crossfade back to master audio with vocals
      setKaraokeStatusMessage(null);
      crossfadeToSource(track.stream_url, false);
      return;
    }

    // Turn Karaoke ON
    const instrumentalUrl = `/api/public/karaoke/${shareToken}/stream/instrumental`;

    // 1. If stems are already available, crossfade immediately with zero network delay!
    if (track.has_karaoke) {
      crossfadeToSource(instrumentalUrl, true);
      return;
    }

    // 2. Otherwise check status / generate
    try {
      setIsKaraokeLoading(true);
      setKaraokeStatusMessage('Checking karaoke stems...');

      const res = await fetch(`/api/public/karaoke/${shareToken}/status`);
      const data = await res.json().catch(() => ({}));

      if (data.exists || data.status === 'ready') {
        setIsKaraokeLoading(false);
        setKaraokeStatusMessage(null);
        crossfadeToSource(instrumentalUrl, true);
        return;
      }

      // Generate stems
      setKaraokeStatusMessage('Isolating vocals with AI...');
      const genRes = await fetch(`/api/public/karaoke/${shareToken}/generate`, {
        method: 'POST',
      });
      if (!genRes.ok) {
        const err = await genRes.json().catch(() => ({}));
        throw new Error(err.detail || 'Karaoke separation currently unavailable');
      }

      let attempts = 0;
      if (karaokePollTimerRef.current) clearInterval(karaokePollTimerRef.current);

      karaokePollTimerRef.current = setInterval(async () => {
        attempts++;
        if (attempts > 30) {
          clearInterval(karaokePollTimerRef.current);
          setIsKaraokeLoading(false);
          setKaraokeStatusMessage('Stem separation timed out. Please try again.');
          setTimeout(() => setKaraokeStatusMessage(null), 4000);
          return;
        }

        try {
          const pollRes = await fetch(`/api/public/karaoke/${shareToken}/status`);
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
      console.error('[PublicPlayer] Karaoke error:', err);
      setIsKaraokeLoading(false);
      setKaraokeStatusMessage(err.message || 'Karaoke unavailable');
      setTimeout(() => setKaraokeStatusMessage(null), 4000);
    }
  };

  // 4. Play/Pause Toggle
  const togglePlay = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) {
      audio.play().catch((err) => console.error('Play prevented:', err));
    } else {
      audio.pause();
    }
  };

  // 5. Seek Scrubber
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

  // 6. Volume Control
  const handleVolumeChange = (e) => {
    const newVol = parseFloat(e.target.value);
    setVolume(newVol);
    if (audioRef.current) {
      audioRef.current.volume = newVol;
    }
    setIsMuted(newVol === 0);
  };

  const toggleMute = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (isMuted) {
      audio.volume = volume || 0.8;
      setIsMuted(false);
    } else {
      audio.volume = 0;
      setIsMuted(true);
    }
  };

  // 7. Parsed Lyrics
  const parsedLyrics = useMemo(() => {
    if (!lyrics) return [];
    const rawLrc = lyrics.syncedLyrics || lyrics.synced_lyrics;
    if (rawLrc) {
      return parseLrc(rawLrc);
    }
    return [];
  }, [lyrics]);

  const plainLyricsText = useMemo(() => {
    if (!lyrics) return '';
    if (parsedLyrics.length > 0) return '';
    return formatPlainLyrics(lyrics.plainLyrics || lyrics.plain_lyrics || '');
  }, [lyrics, parsedLyrics]);

  // Active Lyric Line Tracker
  useEffect(() => {
    if (!parsedLyrics.length) return;
    let idx = -1;
    for (let i = 0; i < parsedLyrics.length; i++) {
      if (currentTime >= parsedLyrics[i].time - 0.25) {
        idx = i;
      } else {
        break;
      }
    }
    setActiveLineIdx(idx);
  }, [currentTime, parsedLyrics]);

  // Auto-scroll lyrics to active line
  useEffect(() => {
    if (userScrolledLyrics || activeLineIdx < 0 || !isLyricsOpen) return;
    const el = activeLineRef.current;
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [activeLineIdx, userScrolledLyrics, isLyricsOpen]);

  const handleLyricsUserScroll = () => {
    setUserScrolledLyrics(true);
    if (userScrollTimeoutRef.current) clearTimeout(userScrollTimeoutRef.current);
    userScrollTimeoutRef.current = setTimeout(() => {
      setUserScrolledLyrics(false);
    }, 4000);
  };

  const handleCopyLink = () => {
    if (navigator?.clipboard?.writeText) {
      navigator.clipboard.writeText(window.location.href);
      setHasCopied(true);
      setTimeout(() => setHasCopied(false), 2500);
    }
  };

  // Render Loading State
  if (isLoading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-screen bg-surface-base text-white p-4">
        <Loader2 size={36} className="animate-spin text-brand-500 mb-4" />
        <p className="text-sm text-content-muted">Loading shared song...</p>
      </div>
    );
  }

  // Render Error / Expired State
  if (error || !track) {
    return (
      <div className="flex flex-col items-center justify-center min-h-screen bg-surface-base text-white p-6 text-center">
        <div className={`w-16 h-16 rounded-full border flex items-center justify-center mb-4 ${
          isExpired
            ? 'bg-amber-500/10 border-amber-500/20 text-amber-400'
            : 'bg-red-500/10 border-red-500/20 text-red-400'
        }`}>
          {isExpired ? <Clock size={32} /> : <AlertCircle size={32} />}
        </div>
        <h1 className="text-2xl font-bold mb-2">
          {isExpired ? 'Share Link Expired' : 'Song Unavailable'}
        </h1>
        <p className="text-sm text-content-secondary max-w-sm mb-6">
          {isExpired
            ? 'This public share link has expired. Ask the sender for a new link, or sign in if you have a MattLab Music account.'
            : (error || 'This link may have been revoked or is no longer valid.')}
        </p>
        <div className="flex items-center gap-3">
          {isExpired && (
            <button
              onClick={() => {
                // Save pending share URL so after login they get handed off directly to the song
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

  return (
    <div className="relative min-h-screen w-full bg-surface-base text-content-primary overflow-x-hidden flex flex-col select-none font-sans">
      {/* Dynamic Ambient Blur Backdrop */}
      <div 
        className="fixed inset-0 pointer-events-none opacity-30 blur-3xl scale-125 transition-all duration-1000 z-0"
        style={{
          backgroundImage: `url(${track.cover_url})`,
          backgroundPosition: 'center',
          backgroundSize: 'cover',
        }}
      />
      <div className="fixed inset-0 bg-black/60 pointer-events-none z-0" />

      {/* Top Header Bar */}
      <header className="relative z-10 w-full px-5 py-4 flex items-center justify-between border-b border-white/5 backdrop-blur-md">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-full bg-brand-500/20 border border-brand-500/30 flex items-center justify-center text-brand-400">
            <MattLabLogo size={20} />
          </div>
          <div>
            <h1 className="text-sm font-extrabold text-white tracking-wide">MattLab Music</h1>
            <p className="text-[10px] text-content-muted flex items-center gap-1">
              <Globe size={10} className="text-purple-400" />
              <span>Public Song Share</span>
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={handleCopyLink}
            className="px-3 py-1.5 rounded-full bg-white/10 hover:bg-white/20 text-xs font-semibold text-white flex items-center gap-1.5 transition active:scale-95 border border-white/5"
            title="Copy link to song"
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

      {/* Main Player Stage */}
      <main className="relative z-10 flex-1 max-w-4xl w-full mx-auto p-4 sm:p-8 flex flex-col lg:flex-row items-center justify-center gap-8 lg:gap-12">
        {/* Left Column: Artwork & Track Meta */}
        <div className="flex flex-col items-center text-center max-w-sm w-full">
          {/* Cover Art with subtle glow */}
          <div className="relative group w-64 h-64 sm:w-72 sm:h-72 rounded-2xl overflow-hidden shadow-2xl bg-surface-elevated border border-white/10 mb-6">
            <img
              src={track.cover_url}
              alt={track.title}
              className="w-full h-full object-cover transition duration-500 group-hover:scale-105"
            />
            {/* Quick Play/Pause Overlay */}
            <div 
              onClick={togglePlay}
              className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center cursor-pointer"
            >
              <div className="w-16 h-16 rounded-full bg-brand-500 text-black flex items-center justify-center shadow-xl transform group-hover:scale-110 transition">
                {isPlaying ? <Pause size={28} className="fill-black" /> : <Play size={28} className="fill-black ml-1" />}
              </div>
            </div>
          </div>

          {/* Badges */}
          <div className="flex items-center gap-2 mb-2 flex-wrap justify-center">
            <span className="text-[10px] font-bold uppercase tracking-wider text-purple-300 bg-purple-500/20 px-2.5 py-0.5 rounded-full border border-purple-500/30 flex items-center gap-1">
              <Globe size={10} />
              <span>Free to Listen</span>
            </span>
            {isKaraokeMode ? (
              <span className="text-[10px] font-bold uppercase tracking-wider text-purple-200 bg-purple-600/50 px-2.5 py-0.5 rounded-full border border-purple-400/50 flex items-center gap-1 animate-pulse">
                <MicOff size={10} />
                <span>Karaoke Stem Active</span>
              </span>
            ) : track.has_karaoke ? (
              <span className="text-[10px] font-semibold text-purple-300 bg-purple-500/10 px-2 py-0.5 rounded-full border border-purple-500/20 flex items-center gap-1">
                <Mic2 size={10} />
                <span>Karaoke Ready</span>
              </span>
            ) : null}
            {track.file_format && (
              <span className="text-[10px] font-semibold text-white/80 bg-white/10 px-2 py-0.5 rounded-full font-mono border border-white/10">
                {track.file_format} {track.bitrate ? `• ${Math.round(track.bitrate / 1000)}k` : ''}
              </span>
            )}
          </div>

          {/* Title & Artist */}
          <h2 className="text-2xl sm:text-3xl font-extrabold text-white leading-tight mb-1">
            {track.title}
          </h2>
          <p className="text-base text-content-secondary font-medium">
            {track.artist_name}
          </p>
          <p className="text-xs text-content-muted mt-0.5">
            {track.album_title} {track.year ? `(${track.year})` : ''}
          </p>
        </div>

        {/* Right Column: Audio Controls & Lyrics Toggle */}
        <div className="flex-1 w-full max-w-md bg-surface-panel/80 backdrop-blur-xl border border-white/10 rounded-2xl p-6 shadow-2xl flex flex-col justify-between">
          <div>
            {/* Tab Header: Player / Lyrics & Karaoke Controls */}
            <div className="flex items-center justify-between pb-4 mb-4 border-b border-white/10">
              <span className="text-xs font-bold uppercase tracking-wider text-content-muted">
                {isLyricsOpen ? 'Lyrics' : 'Now Playing'}
              </span>

              <div className="flex items-center gap-2">
                {/* Karaoke Toggle Button */}
                <button
                  onClick={toggleKaraoke}
                  disabled={isKaraokeLoading}
                  className={`px-3 py-1 rounded-full text-xs font-semibold flex items-center gap-1.5 transition active:scale-95 ${
                    isKaraokeMode
                      ? 'bg-purple-600 hover:bg-purple-500 text-white shadow-lg shadow-purple-500/30 ring-1 ring-purple-400'
                      : 'bg-white/10 hover:bg-white/15 text-white border border-white/5'
                  }`}
                  title={isKaraokeMode ? 'Restore vocals' : 'Sing along with AI Karaoke (Remove vocals)'}
                >
                  {isKaraokeLoading ? (
                    <Loader2 size={13} className="animate-spin text-purple-300" />
                  ) : isKaraokeMode ? (
                    <MicOff size={13} className="text-purple-200" />
                  ) : (
                    <Mic2 size={13} className="text-purple-400" />
                  )}
                  <span>
                    {isKaraokeLoading
                      ? 'Isolating...'
                      : isKaraokeMode
                      ? 'Karaoke ON'
                      : 'Karaoke'}
                  </span>
                </button>

                {track.has_lyrics && (
                  <button
                    onClick={() => setIsLyricsOpen(!isLyricsOpen)}
                    className={`px-3 py-1 rounded-full text-xs font-semibold flex items-center gap-1.5 transition ${
                      isLyricsOpen
                        ? 'bg-brand-500 text-black font-bold'
                        : 'bg-white/10 hover:bg-white/15 text-white border border-white/5'
                    }`}
                  >
                    <Mic2 size={13} />
                    <span>{isLyricsOpen ? 'Show Player' : 'View Lyrics'}</span>
                  </button>
                )}
              </div>
            </div>

            {/* Karaoke Status / Loading Banner */}
            {karaokeStatusMessage && (
              <div className="mb-3 px-3 py-2 rounded-xl bg-purple-500/15 border border-purple-500/30 text-xs text-purple-200 flex items-center justify-between animate-in fade-in">
                <div className="flex items-center gap-2">
                  {isKaraokeLoading && <Loader2 size={13} className="animate-spin text-purple-400 shrink-0" />}
                  <span>{karaokeStatusMessage}</span>
                </div>
                {karaokeProgress > 0 && isKaraokeLoading && (
                  <span className="font-mono text-[11px] text-purple-300 font-bold">{karaokeProgress}%</span>
                )}
              </div>
            )}

            {/* Lyrics View Panel */}
            {isLyricsOpen ? (
              <div
                ref={lyricsContainerRef}
                onScroll={handleLyricsUserScroll}
                className="h-64 sm:h-72 overflow-y-auto pr-1 space-y-3 select-text text-center scrollbar-thin"
              >
                {isKaraokeMode && (
                  <div className="mb-2 py-1 px-3 rounded-full bg-purple-500/20 border border-purple-500/30 text-[11px] font-bold text-purple-300 inline-flex items-center gap-1.5">
                    <Sparkles size={11} className="text-purple-400" />
                    <span>Karaoke Mode Active • Vocals Removed</span>
                  </div>
                )}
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
                        className={`text-sm sm:text-base cursor-pointer py-1 px-2 rounded-lg transition-all duration-200 ${
                          isActive
                            ? 'text-brand-400 font-bold scale-105 bg-brand-500/10'
                            : 'text-content-secondary hover:text-white hover:bg-white/5'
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
            ) : (
              /* Player Info Box */
              <div className="h-64 sm:h-72 flex flex-col justify-center items-center text-center p-4">
                <div className="w-20 h-20 rounded-full bg-brand-500/10 border border-brand-500/20 flex items-center justify-center text-brand-400 mb-4 animate-pulse">
                  <Music2 size={36} />
                </div>
                <h3 className="text-lg font-bold text-white mb-1">High-Fidelity Audio</h3>
                <p className="text-xs text-content-secondary max-w-xs mb-3">
                  Streaming directly from MattLab Music's lossless library in full uncompressed audio fidelity.
                </p>
                <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/5 border border-white/5 text-[11px] text-content-muted">
                  <Sparkles size={12} className="text-brand-400" />
                  <span>No sign-up or app download required</span>
                </div>
              </div>
            )}
          </div>

          {/* Interactive Player Controls Footer */}
          <div className="pt-4 border-t border-white/10 space-y-3">
            {/* Scrubber Timeline */}
            <div>
              <div
                onClick={handleScrub}
                className="relative w-full h-2 bg-white/15 rounded-full cursor-pointer group flex items-center"
              >
                {/* Buffered Bar */}
                <div
                  className="absolute left-0 top-0 bottom-0 bg-white/20 rounded-full transition-all"
                  style={{ width: `${bufferedPercent}%` }}
                />
                {/* Progress Bar */}
                <div
                  className="absolute left-0 top-0 bottom-0 bg-brand-500 rounded-full transition-all"
                  style={{ width: `${progressPercent}%` }}
                />
                {/* Scrubber Knob */}
                <div
                  className="absolute w-3.5 h-3.5 bg-white rounded-full shadow-md -ml-1.5 scale-0 group-hover:scale-100 transition"
                  style={{ left: `${progressPercent}%` }}
                />
              </div>

              {/* Time Indicators */}
              <div className="flex items-center justify-between text-[11px] text-content-muted font-mono mt-1">
                <span>{formatTime(currentTime)}</span>
                <span>{formatTime(duration)}</span>
              </div>
            </div>

            {/* Playback Controls Row */}
            <div className="flex items-center justify-between">
              {/* Loop Toggle */}
              <button
                onClick={() => setIsLooping(!isLooping)}
                className={`p-2 rounded-full transition ${
                  isLooping ? 'text-brand-400 bg-brand-500/10' : 'text-content-muted hover:text-white'
                }`}
                title={isLooping ? 'Looping enabled' : 'Loop song'}
              >
                <RotateCcw size={16} />
              </button>

              {/* Central Play/Pause Button */}
              <button
                onClick={togglePlay}
                className="w-14 h-14 rounded-full bg-brand-500 hover:bg-brand-400 text-black flex items-center justify-center shadow-xl transition active:scale-95 hover:scale-105"
                title={isPlaying ? 'Pause' : 'Play'}
              >
                {isPlaying ? (
                  <Pause size={24} className="fill-black" />
                ) : (
                  <Play size={24} className="fill-black ml-0.5" />
                )}
              </button>

              {/* Volume Slider */}
              <div className="flex items-center gap-1.5 group">
                <button
                  onClick={toggleMute}
                  className="p-2 text-content-muted hover:text-white transition"
                  title={isMuted ? 'Unmute' : 'Mute'}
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
                  className="w-16 sm:w-20 accent-brand-500 h-1 bg-white/20 rounded-lg cursor-pointer"
                />
              </div>
            </div>
          </div>
        </div>
      </main>

      {/* Footer Branding */}
      <footer className="relative z-10 w-full py-4 text-center text-xs text-content-muted border-t border-white/5">
        <p>
          Powered by <strong className="text-white">MattLab Music</strong> • Private Personal Streaming Cloud
        </p>
      </footer>
    </div>
  );
};
