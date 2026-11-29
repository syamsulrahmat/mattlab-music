import React, { useEffect, useState, useRef } from 'react';
import { Play, Pause, Clock, Heart, Plus, Check, Shuffle, MoreVertical } from 'lucide-react';
import { usePlayer } from '../context/PlayerContext';
import { shuffleArray, shuffledQueueStartingWith } from '../utils/shuffle';

const formatDuration = (seconds) => {
  if (!seconds || isNaN(seconds)) return '0:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
};

export const AlbumDetail = ({ 
  albumId, 
  onBack, 
  onAddToPlaylist, 
  onSelectArtist, 
  onContextMenu,
  onPlaylistCreated
}) => {
  const [album, setAlbum] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [selectedTrackIds, setSelectedTrackIds] = useState(new Set());
  const [lastSelectedTrackIdx, setLastSelectedTrackIdx] = useState(null);
  const [addedToLibrary, setAddedToLibrary] = useState(false);
  const [isAddingToLibrary, setIsAddingToLibrary] = useState(false);

  const { 
    currentTrack, 
    isPlaying, 
    isBuffering,
    playTrack, 
    togglePlay, 
    isShuffle, 
    toggleShuffle, 
    setQueue, 
    setQueueIndex, 
    isFavorite, 
    toggleFavorite 
  } = usePlayer();

  useEffect(() => {
    let isMounted = true;
    setIsLoading(true);
    setSelectedTrackIds(new Set());
    setLastSelectedTrackIdx(null);

    fetch(`/api/albums/${albumId}`)
      .then((res) => res.json())
      .then((data) => {
        if (isMounted) {
          setAlbum(data);
          setIsLoading(false);
        }
      })
      .catch((err) => {
        console.error('Failed to load album:', err);
        if (isMounted) setIsLoading(false);
      });

    return () => {
      isMounted = false;
    };
  }, [albumId]);

  const tracks = Array.isArray(album?.tracks) ? album.tracks : [];

  const isCurrentAlbumPlaying =
    currentTrack && tracks.some((t) => t.id === currentTrack.id);

  const handleTrackPlay = (track) => {
    if (isShuffle && tracks.length > 1) {
      playTrack(track, shuffledQueueStartingWith(track, tracks));
    } else {
      playTrack(track, tracks);
    }
  };

  const handlePlayAll = () => {
    if (isCurrentAlbumPlaying) {
      togglePlay();
    } else if (tracks.length > 0) {
      if (isShuffle) {
        const shuffled = shuffleArray(tracks);
        playTrack(shuffled[0], shuffled);
      } else {
        playTrack(tracks[0], tracks);
      }
    }
  };

  const handleToggleShuffle = () => {
    const nextShuffle = !isShuffle;
    toggleShuffle();

    if (nextShuffle) {
      if (isCurrentAlbumPlaying && currentTrack) {
        setQueue(shuffledQueueStartingWith(currentTrack, tracks));
        setQueueIndex(0);
      } else if (!isPlaying && tracks.length > 0) {
        const shuffled = shuffleArray(tracks);
        playTrack(shuffled[0], shuffled);
      }
    } else {
      if (isCurrentAlbumPlaying && currentTrack) {
        const currIdx = tracks.findIndex((t) => t.id === currentTrack.id);
        setQueue(tracks);
        setQueueIndex(currIdx !== -1 ? currIdx : 0);
      }
    }
  };

  const handleAddToLibrary = async () => {
    if (!album || isAddingToLibrary) return;
    setIsAddingToLibrary(true);
    try {
      const res = await fetch(`/api/playlists/from-album/${album.id}`, { method: 'POST', credentials: 'include' });
      if (res.ok) {
        setAddedToLibrary(true);
        if (onPlaylistCreated) onPlaylistCreated();
        setTimeout(() => setAddedToLibrary(false), 3500);
      }
    } catch (err) {
      console.error('Failed to add album to library:', err);
    } finally {
      setIsAddingToLibrary(false);
    }
  };

  const handleRowClick = (e, track, idx) => {
    // On mobile devices, single tap triggers playback directly, or toggles pause if already playing
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      if (currentTrack?.id === track.id) {
        togglePlay();
      } else {
        handleTrackPlay(track);
      }
      return;
    }

    if (e.shiftKey && lastSelectedTrackIdx !== null) {
      const start = Math.min(lastSelectedTrackIdx, idx);
      const end = Math.max(lastSelectedTrackIdx, idx);
      const nextSet = new Set(selectedTrackIds);
      for (let i = start; i <= end; i++) {
        if (tracks[i]) nextSet.add(tracks[i].id);
      }
      setSelectedTrackIds(nextSet);
    } else if (e.ctrlKey || e.metaKey) {
      setSelectedTrackIds((prev) => {
        const next = new Set(prev);
        if (next.has(track.id)) next.delete(track.id);
        else next.add(track.id);
        return next;
      });
      setLastSelectedTrackIdx(idx);
    } else {
      setSelectedTrackIds(new Set([track.id]));
      setLastSelectedTrackIdx(idx);
    }
  };

  // Keyboard navigation & selection
  const tracksRef = useRef(tracks);
  useEffect(() => { tracksRef.current = tracks; }, [tracks]);

  const selectedTrackIdsRef = useRef(selectedTrackIds);
  useEffect(() => { selectedTrackIdsRef.current = selectedTrackIds; }, [selectedTrackIds]);

  const lastSelectedTrackIdxRef = useRef(lastSelectedTrackIdx);
  useEffect(() => { lastSelectedTrackIdxRef.current = lastSelectedTrackIdx; }, [lastSelectedTrackIdx]);

  useEffect(() => {
    const handleKeyDown = (e) => {
      if (['INPUT', 'TEXTAREA'].includes(e.target.tagName)) return;

      const currentSelectedIds = selectedTrackIdsRef.current;
      const currentTracks = tracksRef.current;
      const currentLastIdx = lastSelectedTrackIdxRef.current;

      // 1. Enter to play selected track
      if (e.key === 'Enter' && currentSelectedIds.size === 1 && currentTracks.length > 0) {
        const [singleId] = Array.from(currentSelectedIds);
        const found = currentTracks.find((t) => t.id === singleId);
        if (found) {
          e.preventDefault();
          handleTrackPlay(found);
        }
        return;
      }

      // 2. Escape to deselect
      if (e.key === 'Escape' && currentSelectedIds.size > 0) {
        setSelectedTrackIds(new Set());
        selectedTrackIdsRef.current = new Set();
        return;
      }

      // 3. Plain ArrowUp / ArrowDown to switch selected song & scroll into view
      if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.code === 'ArrowUp' || e.code === 'ArrowDown')) {
        if (currentTracks.length === 0 || currentSelectedIds.size === 0) return;

        // Only hijack arrow keys if the selected track is visible in the viewport;
        // otherwise let the browser perform natural keyboard scrolling.
        const anchorTrack =
          (currentLastIdx !== null && currentLastIdx >= 0 && currentTracks[currentLastIdx]) ||
          currentTracks.find((t) => currentSelectedIds.has(t.id));
        const anchorEl = anchorTrack ? document.querySelector(`[data-track-id="${anchorTrack.id}"]`) : null;
        if (!anchorEl || anchorEl.offsetParent === null) return;
        const rect = anchorEl.getBoundingClientRect();
        if (rect.bottom < 0 || rect.top > window.innerHeight) return;

        e.preventDefault();
        const scrollBehavior = e.repeat ? 'auto' : 'smooth';

        if (e.code === 'ArrowDown') {
          let nextIdx = 0;
          if (currentLastIdx !== null && currentLastIdx >= 0 && currentLastIdx < currentTracks.length) {
            nextIdx = Math.min(currentTracks.length - 1, currentLastIdx + 1);
          } else if (currentSelectedIds.size > 0) {
            const maxIdx = currentTracks.reduce(
              (acc, t, idx) => (currentSelectedIds.has(t.id) ? Math.max(acc, idx) : acc),
              -1
            );
            nextIdx = maxIdx !== -1 ? Math.min(currentTracks.length - 1, maxIdx + 1) : 0;
          }

          const nextTrack = currentTracks[nextIdx];
          if (nextTrack) {
            let nextSet;
            if (e.shiftKey) {
              nextSet = new Set([...currentSelectedIds, nextTrack.id]);
            } else {
              nextSet = new Set([nextTrack.id]);
            }
            setSelectedTrackIds(nextSet);
            selectedTrackIdsRef.current = nextSet;
            setLastSelectedTrackIdx(nextIdx);
            lastSelectedTrackIdxRef.current = nextIdx;

            const el = document.querySelector(`[data-track-id="${nextTrack.id}"]`);
            if (el) el.scrollIntoView({ block: 'nearest', behavior: scrollBehavior });
          }
        } else if (e.code === 'ArrowUp') {
          let prevIdx = currentTracks.length - 1;
          if (currentLastIdx !== null && currentLastIdx >= 0 && currentLastIdx < currentTracks.length) {
            prevIdx = Math.max(0, currentLastIdx - 1);
          } else if (currentSelectedIds.size > 0) {
            const minIdx = currentTracks.reduce(
              (acc, t, idx) => (currentSelectedIds.has(t.id) ? Math.max(acc, idx) : acc),
              -1
            );
            prevIdx = minIdx !== -1 ? Math.max(0, minIdx - 1) : 0;
          }

          const prevTrack = currentTracks[prevIdx];
          if (prevTrack) {
            let nextSet;
            if (e.shiftKey) {
              nextSet = new Set([...currentSelectedIds, prevTrack.id]);
            } else {
              nextSet = new Set([prevTrack.id]);
            }
            setSelectedTrackIds(nextSet);
            selectedTrackIdsRef.current = nextSet;
            setLastSelectedTrackIdx(prevIdx);
            lastSelectedTrackIdxRef.current = prevIdx;

            const el = document.querySelector(`[data-track-id="${prevTrack.id}"]`);
            if (el) el.scrollIntoView({ block: 'nearest', behavior: scrollBehavior });
          }
        }
        return;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [tracks, isShuffle, playTrack]);

  if (isLoading || !album) {
    return (
      <div className="flex items-center justify-center h-64 text-content-secondary">
        <div className="animate-spin rounded-full h-8 w-8 border-t-2 border-brand-500" />
      </div>
    );
  }

  const totalSeconds = tracks.reduce((acc, t) => acc + (t.duration_seconds || 0), 0);
  const totalMins = Math.floor(totalSeconds / 60);

  return (
    <div 
      data-dev-component="AlbumDetail"
      data-dev-file="src/components/AlbumDetail.jsx"
      data-dev-desc="Album showcase with full-bleed cover banner, release metadata, and tracklist table"
      className="pb-16 select-none relative w-full"
    >
      {/* Full-bleed Header Banner taking all the area without back button */}
      <div className="bg-gradient-to-b from-purple-950/45 via-surface-panel/75 to-surface-island px-6 sm:px-8 pt-8 sm:pt-10 pb-8 sm:pb-10 w-full border-b border-border-subtle">
        <div className="flex flex-col md:flex-row gap-6 md:gap-7 items-start md:items-end">
          <img
            src={album.cover_url}
            alt={album.title}
            className="w-44 h-44 sm:w-52 sm:h-52 rounded-xl shadow-2xl object-cover bg-surface-elevated shrink-0 border border-border-medium"
          />
          <div className="flex-1 flex flex-col justify-end min-w-0">
            <span className="text-xs uppercase font-bold tracking-widest text-content-secondary">
              Album
            </span>
            <h1 className="text-3xl sm:text-4xl md:text-5xl font-black text-content-primary mt-1 mb-3 tracking-tight break-words line-clamp-2 md:line-clamp-none">
              {album.title}
            </h1>
            <div className="flex items-center gap-2 text-xs sm:text-sm text-content-secondary font-medium flex-wrap">
              <span
                onClick={() => onSelectArtist && onSelectArtist(album.artist_id)}
                className="text-content-primary font-semibold hover:underline cursor-pointer"
              >
                {album.artist_name}
              </span>
              {album.year && <span>• {album.year}</span>}
              <span>• {tracks.length} songs</span>
              <span>• {totalMins} min</span>
            </div>
          </div>
        </div>
      </div>

      {/* Action Bar (scrolls naturally with page) */}
      <div className="px-6 sm:px-8 py-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <button
            onClick={handlePlayAll}
            className="w-14 h-14 min-w-[3.5rem] min-h-[3.5rem] rounded-full aspect-square bg-brand-500 hover:bg-brand-400 hover:scale-105 active:scale-95 text-black flex items-center justify-center shadow-2xl transition shrink-0"
            title={isCurrentAlbumPlaying && isPlaying ? "Pause" : "Play Album"}
          >
            {isCurrentAlbumPlaying && isPlaying ? (
              <Pause size={24} className="fill-black" />
            ) : (
              <Play size={24} className="fill-black ml-1" />
            )}
          </button>

          <button
            onClick={handleToggleShuffle}
            className={`p-3 rounded-full hover:bg-white/10 transition shrink-0 ${
              isShuffle ? 'text-brand-500' : 'text-content-secondary hover:text-content-primary'
            }`}
            title={isShuffle ? "Disable shuffle" : "Enable shuffle"}
          >
            <Shuffle size={20} />
          </button>

          <button
            onClick={handleAddToLibrary}
            disabled={isAddingToLibrary}
            className="hidden sm:flex items-center gap-2 px-4 py-2 rounded-full bg-surface-elevated2 hover:bg-surface-hover text-content-primary text-xs font-bold transition border border-border-medium active:scale-95 shrink-0"
            title="Add album to library as playlist"
          >
            {addedToLibrary ? (
              <>
                <Check size={16} className="text-brand-500" />
                <span className="text-brand-500">Added to Library</span>
              </>
            ) : (
              <>
                <Plus size={16} />
                <span>Add to Library</span>
              </>
            )}
          </button>

          {/* Album Options 3-Dots Button */}
          <button
            onClick={(e) => {
              if (onContextMenu) {
                onContextMenu(e, 'album', album);
              }
            }}
            className="w-10 h-10 rounded-full flex items-center justify-center text-content-secondary hover:text-white hover:bg-white/10 active:scale-90 transition shrink-0"
            title="Album options"
          >
            <MoreVertical size={20} />
          </button>
        </div>
      </div>

      {/* Tracklist Table */}
      <div className="px-6 sm:px-8 pb-12">
        {tracks.length > 0 && (
          <div>
            <div className="hidden md:block sticky top-0 z-30 bg-surface-island/95 backdrop-blur-md rounded-lg mb-1 border-b border-border-medium shadow-md">
              <div className="grid grid-cols-[40px_1fr_40px_40px_70px] px-3 sm:px-4 py-2.5 text-xs font-semibold uppercase text-content-secondary items-center tracking-wider select-none">
                <span className="text-center">#</span>
                <span className="truncate pr-4">Title</span>
                <span />
                <span />
                <span className="text-right flex items-center justify-end">
                  <Clock size={14} />
                </span>
              </div>
            </div>

            <div className="space-y-0.5">
          {tracks.map((track, idx) => {
            const isThisTrack = currentTrack?.id === track.id;
            const isThisPlaying = isThisTrack && isPlaying;
            const isThisBuffering = isThisTrack && isBuffering;
            const isSelected = selectedTrackIds.has(track.id);
            const isFav = isFavorite(track.id);

            return (
              <div
                key={track.id}
                data-track-id={track.id}
                onClick={(e) => handleRowClick(e, track, idx)}
                onDoubleClick={() => handleTrackPlay(track)}
                onContextMenu={(e) => {
                  if (onContextMenu) {
                    e.preventDefault();
                    const isMulti = selectedTrackIds.has(track.id) && selectedTrackIds.size > 1;
                    const orderedTracks = isMulti
                      ? tracks.filter((t) => selectedTrackIds.has(t.id))
                      : [track];
                    onContextMenu(e, 'track', {
                      ...track,
                      selectedTracks: orderedTracks,
                      track_ids: orderedTracks.map((t) => t.id),
                      album_id: album.id,
                      album_title: album.title,
                      cover_url: album.cover_url,
                    });
                  }
                }}
                draggable="true"
                onDragStart={(e) => {
                  const isMulti = selectedTrackIds.has(track.id) && selectedTrackIds.size > 1;
                  const orderedTracks = isMulti
                    ? tracks.filter((t) => selectedTrackIds.has(t.id))
                    : [track];
                  const trackIds = orderedTracks.map((t) => t.id);

                  e.dataTransfer.setData('application/json', JSON.stringify({
                    id: track.id,
                    track_ids: trackIds,
                    tracks: orderedTracks,
                    title: track.title,
                    artist_name: track.artist_name || album.artist_name,
                    album_id: album.id,
                    album_title: album.title,
                    cover_url: album.cover_url,
                  }));
                  e.dataTransfer.setData('text/plain', trackIds.join(','));
                  e.dataTransfer.effectAllowed = 'copy';
                }}
                className={`grid grid-cols-[1fr_auto] md:grid-cols-[40px_1fr_40px_40px_70px] px-3 sm:px-4 py-2.5 rounded-lg group transition items-center cursor-default select-none min-w-0 max-w-full overflow-hidden ${
                  isSelected
                    ? 'bg-surface-hover ring-1 ring-white/20 text-content-primary'
                    : 'hover:bg-surface-elevated text-content-primary'
                }`}
              >
                {/* Column 1: Index / Play-Pause / Animated Equalizer / Loading Spinner (hidden on mobile) */}
                <div className="hidden md:flex items-center justify-center w-8 h-8">
                  {isThisBuffering ? (
                    /* Spinner stays visible even on hover until song actually plays */
                    <div
                      onClick={(e) => {
                        e.stopPropagation();
                        togglePlay();
                      }}
                      className="flex items-center justify-center w-7 h-7 cursor-pointer"
                      title="Buffering audio... (click to cancel)"
                    >
                      <div className="w-3.5 h-3.5 border-2 border-brand-500 border-t-transparent rounded-full animate-spin" />
                    </div>
                  ) : (
                    <>
                      {/* Unfocused state (group-hover:hidden) */}
                      <div className="flex items-center justify-center group-hover:hidden">
                        {isThisPlaying ? (
                          /* Animated Equalizer Bars */
                          <div className="flex items-end justify-center gap-[2.5px] w-3.5 h-3.5 pb-0.5" title="Playing">
                            <span className="w-[3px] bg-brand-500 rounded-full animate-eq-1" />
                            <span className="w-[3px] bg-brand-500 rounded-full animate-eq-2" />
                            <span className="w-[3px] bg-brand-500 rounded-full animate-eq-3" />
                            <span className="w-[3px] bg-brand-500 rounded-full animate-eq-4" />
                          </div>
                        ) : (
                          /* Normal track number (green if current track paused, gray otherwise) */
                          <span className={`text-sm font-medium ${isThisTrack ? 'text-brand-500' : 'text-content-secondary'}`}>
                            {idx + 1}
                          </span>
                        )}
                      </div>

                      {/* Hover state (hidden group-hover:flex) */}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (isThisTrack) {
                            togglePlay();
                          } else {
                            handleTrackPlay(track);
                          }
                        }}
                        className="hidden group-hover:flex items-center justify-center w-7 h-7 text-content-primary hover:text-brand-400 transition"
                        title={isThisPlaying ? "Pause" : "Play"}
                      >
                        {isThisPlaying ? (
                          <Pause size={15} className="fill-current" />
                        ) : (
                          <Play size={15} className="fill-current ml-0.5" />
                        )}
                      </button>
                    </>
                  )}
                </div>

                {/* Column 2: Title & Artist info */}
                <div className="truncate pr-4">
                  <p className={`text-sm font-medium truncate ${isThisTrack ? 'text-brand-500' : 'text-content-primary'}`}>
                    {track.title}
                  </p>
                  <p className="text-xs text-content-secondary truncate mt-0.5">
                    <span
                      onClick={(e) => {
                        e.stopPropagation();
                        if (onSelectArtist) onSelectArtist(track.artist_id || album.artist_id);
                      }}
                      className="hover:underline hover:text-content-primary cursor-pointer"
                    >
                      {track.artist_name || album.artist_name}
                    </span>
                    {track.file_format && (
                      <span className="text-content-subtle"> • <span className="uppercase text-[10px]">{track.file_format}</span></span>
                    )}
                  </p>
                </div>

                {/* Column 3: Add to playlist (hidden on mobile) */}
                <div className="hidden md:flex items-center justify-center">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      if (onAddToPlaylist) onAddToPlaylist(track);
                    }}
                    className="opacity-0 group-hover:opacity-100 p-1 text-content-muted hover:text-content-primary transition"
                    title="Add to playlist"
                  >
                    <Plus size={16} />
                  </button>
                </div>

                {/* Column 4: Favorite button (hidden on mobile) */}
                <div className="hidden md:flex items-center justify-center">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleFavorite(track.id);
                    }}
                    className={`p-1 transition ${
                      isFav ? 'text-brand-500' : 'opacity-0 group-hover:opacity-100 text-content-muted hover:text-content-primary'
                    }`}
                    title={isFav ? 'Remove from Liked Songs' : 'Save to Liked Songs'}
                  >
                    <Heart size={16} className={isFav ? 'fill-brand-500' : ''} />
                  </button>
                </div>

                {/* Column 5: Duration & Mobile 3-Dots */}
                <div className="flex items-center justify-end gap-1">
                  <span className="hidden md:inline text-right text-xs font-mono text-content-secondary">
                    {formatDuration(track.duration_seconds)}
                  </span>
                  <button
                    type="button"
                    onTouchStart={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (onContextMenu) {
                        onContextMenu(e, 'track', {
                          ...track,
                          album_id: album.id,
                          album_title: album.title,
                          cover_url: album.cover_url,
                        });
                      }
                    }}
                    className="md:hidden w-11 h-11 -mr-2 rounded-full flex items-center justify-center text-content-secondary hover:text-white active:scale-90 transition shrink-0"
                    title="Track Options"
                  >
                    <MoreVertical size={18} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    )}
  </div>
</div>
);
};
