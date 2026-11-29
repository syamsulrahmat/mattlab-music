import React, { useState, useEffect, useRef } from 'react';
import { X, Copy, Check, Share2, Sparkles, Globe, Loader2, Clock, ListMusic } from 'lucide-react';
import { usePlayer } from '../context/PlayerContext';
import { PlaylistCover } from './PlaylistCover';

const EXPIRATION_OPTIONS = [
  { id: '24h', label: '24 Hours' },
  { id: '7d', label: '7 Days' },
  { id: '30d', label: '30 Days' },
  { id: 'never', label: 'Never' },
];

function formatExpirationLabel(expiresAt) {
  if (!expiresAt) return 'Never expires for public visitors';
  try {
    const clean = String(expiresAt).replace(' ', 'T') + (String(expiresAt).endsWith('Z') ? '' : 'Z');
    const exp = new Date(clean);
    const diffMs = exp.getTime() - Date.now();
    if (diffMs <= 0) return 'Expired for public (click preset to renew)';
    const diffHours = Math.ceil(diffMs / (1000 * 60 * 60));
    if (diffHours <= 24) return `Expires in ${diffHours} hour${diffHours === 1 ? '' : 's'}`;
    const diffDays = Math.ceil(diffHours / 24);
    return `Expires in ${diffDays} day${diffDays === 1 ? '' : 's'}`;
  } catch {
    return 'Active link';
  }
}

function inferPresetFromExpiresAt(expiresAt) {
  if (!expiresAt) return 'never';
  try {
    const clean = String(expiresAt).replace(' ', 'T') + (String(expiresAt).endsWith('Z') ? '' : 'Z');
    const diffHours = (new Date(clean).getTime() - Date.now()) / (1000 * 60 * 60);
    if (diffHours <= 0) return '7d';
    if (diffHours <= 26) return '24h';
    if (diffHours <= 8 * 24) return '7d';
    return '30d';
  } catch {
    return '7d';
  }
}

export const ShareModal = ({ track, playlist, isOpen, onClose }) => {
  const { showToast } = usePlayer();
  const [shareData, setShareData] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isUpdatingExpiry, setIsUpdatingExpiry] = useState(false);
  const [selectedExpiry, setSelectedExpiry] = useState('7d');
  const [hasCopied, setHasCopied] = useState(false);
  const [error, setError] = useState(null);
  const lastFetchedKeyRef = useRef(null);

  const isPlaylist = Boolean(playlist && !track);
  const targetId = isPlaylist ? playlist?.id : track?.id;
  const targetKey = targetId ? `${isPlaylist ? 'playlist' : 'track'}:${targetId}` : null;

  // Dedicated Escape key listener
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose?.();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  // Fetch / generate share link (isolated from onClose and parent re-renders)
  useEffect(() => {
    if (!isOpen || !targetKey) {
      return;
    }

    if (lastFetchedKeyRef.current === targetKey && shareData) {
      setIsLoading(false);
      return;
    }

    let isSubscribed = true;
    lastFetchedKeyRef.current = targetKey;
    setIsLoading(true);
    setError(null);
    setHasCopied(false);

    const endpoint = isPlaylist
      ? `/api/share/playlists/${playlist.id}`
      : `/api/share/tracks/${track.id}`;

    fetch(endpoint, {
      method: 'POST',
      credentials: 'include',
    })
      .then(async (res) => {
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.detail || 'Failed to generate share link');
        }
        return res.json();
      })
      .then((data) => {
        if (isSubscribed) {
          setShareData(data);
          setSelectedExpiry(inferPresetFromExpiresAt(data.expires_at));
        }
      })
      .catch((err) => {
        if (isSubscribed) {
          console.error('[Share] Generate link error:', err);
          setError(err.message);
        }
      })
      .finally(() => {
        if (isSubscribed) {
          setIsLoading(false);
        }
      });

    return () => {
      isSubscribed = false;
    };
  }, [isOpen, targetKey]);

  const handleExpiryChange = async (presetId) => {
    if (!targetId || isUpdatingExpiry) return;
    setSelectedExpiry(presetId);
    setIsUpdatingExpiry(true);

    const endpoint = isPlaylist
      ? `/api/share/playlists/${playlist.id}`
      : `/api/share/tracks/${track.id}`;

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expires_in: presetId }),
      });
      if (res.ok) {
        const data = await res.json();
        setShareData(data);
      }
    } catch (err) {
      console.error('[Share] Failed to update expiration:', err);
    } finally {
      setIsUpdatingExpiry(false);
    }
  };

  if (!isOpen || (!track && !playlist)) return null;

  const fullShareUrl = shareData?.share_url
    ? `${window.location.origin}${shareData.share_url}`
    : '';

  const handleCopyLink = async () => {
    if (!fullShareUrl) return;
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(fullShareUrl);
      } else {
        const input = document.getElementById('share-link-input');
        if (input) {
          input.select();
          document.execCommand('copy');
        }
      }
      setHasCopied(true);
      if (showToast) {
        showToast(isPlaylist ? '🔗 Playlist share link copied!' : '🔗 Shareable link copied to clipboard!');
      }
      setTimeout(() => setHasCopied(false), 3000);
    } catch (err) {
      console.error('Copy failed:', err);
    }
  };

  const handleNativeShare = async () => {
    if (!fullShareUrl || !navigator?.share) return;
    try {
      const shareTitle = isPlaylist
        ? playlist.name
        : `${track.title} - ${track.artist_name || track.artist}`;
      const shareText = isPlaylist
        ? `Listen to "${playlist.name}" playlist on MattLab Music`
        : `Listen to "${track.title}" by ${track.artist_name || track.artist} on MattLab Music`;

      await navigator.share({
        title: shareTitle,
        text: shareText,
        url: fullShareUrl,
      });
    } catch (err) {
      if (err.name !== 'AbortError') {
        console.error('Native share failed:', err);
      }
    }
  };

  const canNativeShare = typeof navigator !== 'undefined' && Boolean(navigator.share);

  return (
    <div
      className="fixed inset-0 bg-black/70 backdrop-blur-md flex items-center justify-center z-50 p-4 animate-in fade-in duration-200"
      onClick={onClose}
    >
      <div
        className="bg-surface-panel border border-border-medium rounded-2xl w-full max-w-md overflow-hidden shadow-2xl flex flex-col text-content-primary select-none animate-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between p-5 border-b border-border-subtle">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-full bg-brand-500/10 border border-brand-500/20 flex items-center justify-center text-brand-400">
              <Share2 size={16} />
            </div>
            <div>
              <h2 className="text-base font-bold text-white">
                {isPlaylist ? 'Share Playlist' : 'Share Song'}
              </h2>
              <p className="text-xs text-content-muted">
                Anyone with this link can listen without login
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-content-muted hover:text-white p-1 rounded-full hover:bg-white/10 transition"
          >
            <X size={18} />
          </button>
        </div>

        {/* Content Body */}
        <div className="p-5 space-y-4">
          {/* Summary Card */}
          <div className="flex items-center gap-3.5 p-3 rounded-xl bg-surface-elevated border border-border-subtle">
            {isPlaylist ? (
              <PlaylistCover
                covers={playlist.covers || shareData?.covers || []}
                size="w-14 h-14"
                iconSize={22}
                className="rounded-lg shrink-0 border border-white/10"
              />
            ) : (
              <img
                src={track.cover_url || (track.album_id ? `/api/covers/${track.album_id}` : '/api/covers/0')}
                alt={track.title}
                className="w-14 h-14 rounded-lg object-cover bg-surface-elevated2 shadow-sm shrink-0 border border-white/10"
                onError={(e) => {
                  e.target.onerror = null;
                  e.target.src = '/api/covers/0';
                }}
              />
            )}

            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 mb-0.5">
                <span className="text-[10px] font-bold uppercase tracking-wider text-purple-300 bg-purple-500/20 px-2 py-0.5 rounded-full border border-purple-500/30 flex items-center gap-1">
                  {isPlaylist ? <ListMusic size={10} /> : <Globe size={10} />}
                  <span>{isPlaylist ? 'Public Playlist' : 'Public Stream'}</span>
                </span>
                {!isPlaylist && track.file_format && (
                  <span className="text-[9px] font-semibold text-white/70 bg-white/10 px-1.5 py-0.2 rounded font-mono">
                    {track.file_format.toUpperCase()}
                  </span>
                )}
              </div>
              <p className="text-sm font-bold text-white truncate">
                {isPlaylist ? playlist.name : track.title}
              </p>
              <p className="text-xs text-content-secondary truncate mt-0.5">
                {isPlaylist
                  ? `${shareData?.track_count ?? playlist.track_count ?? 0} songs`
                  : `${track.artist_name || track.artist}${track.album_title ? ` • ${track.album_title}` : ''}`}
              </p>
            </div>
          </div>

          {/* Link Generation / Input */}
          {isLoading ? (
            <div className="py-6 flex flex-col items-center justify-center gap-2 text-content-muted">
              <Loader2 size={24} className="animate-spin text-brand-500" />
              <span className="text-xs">Generating secure link...</span>
            </div>
          ) : error ? (
            <div className="p-3 bg-red-500/10 border border-red-500/20 rounded-xl text-xs text-red-400">
              {error}
            </div>
          ) : (
            <div className="space-y-3.5">
              {/* Expiration Selector */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-[11px] font-semibold uppercase tracking-wider text-content-muted flex items-center gap-1">
                    <Clock size={11} />
                    <span>Public Link Expiration</span>
                  </label>
                  <span className="text-[11px] text-purple-300 font-medium">
                    {isUpdatingExpiry ? 'Updating...' : formatExpirationLabel(shareData?.expires_at)}
                  </span>
                </div>
                <div className="grid grid-cols-4 gap-1.5">
                  {EXPIRATION_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      onClick={() => handleExpiryChange(opt.id)}
                      disabled={isUpdatingExpiry}
                      className={`py-1.5 rounded-lg text-xs font-semibold transition border ${
                        selectedExpiry === opt.id
                          ? 'bg-purple-500/25 border-purple-400/60 text-white'
                          : 'bg-surface-base border-border-subtle text-content-secondary hover:text-white hover:bg-white/5'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Link Input + Copy */}
              <div>
                <label className="text-[11px] font-semibold uppercase tracking-wider text-content-muted block mb-1.5">
                  Shareable Link
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="share-link-input"
                    type="text"
                    readOnly
                    value={fullShareUrl}
                    onClick={(e) => e.target.select()}
                    className="flex-1 bg-surface-base border border-border-medium rounded-xl px-3.5 py-2.5 text-xs text-white font-mono select-all focus:outline-none focus:border-brand-500 transition"
                  />
                  <button
                    onClick={handleCopyLink}
                    className={`px-4 py-2.5 rounded-xl font-bold text-xs flex items-center gap-1.5 transition active:scale-95 shadow-md shrink-0 ${
                      hasCopied
                        ? 'bg-emerald-500 text-black'
                        : 'bg-brand-500 hover:bg-brand-400 text-black'
                    }`}
                  >
                    {hasCopied ? <Check size={14} /> : <Copy size={14} />}
                    <span>{hasCopied ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
              </div>

              {canNativeShare && (
                <button
                  onClick={handleNativeShare}
                  className="w-full py-2.5 rounded-xl font-semibold text-xs bg-white/10 hover:bg-white/15 text-white flex items-center justify-center gap-2 transition active:scale-98 border border-white/5"
                >
                  <Share2 size={14} />
                  <span>Share via Apps (WhatsApp, Messages, AirDrop...)</span>
                </button>
              )}

              {/* Informational Perks */}
              <div className="p-3 rounded-xl bg-white/5 border border-white/5 text-[11px] text-content-secondary space-y-1">
                <p className="flex items-center gap-1.5 text-content-primary font-medium">
                  <Sparkles size={12} className="text-brand-400" />
                  <span>Zero account or password required</span>
                </p>
                <p>• Logged-in MattLab members open directly in the full app (never expires).</p>
                <p>• Public visitors get full streaming, synced lyrics, and AI karaoke.</p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
