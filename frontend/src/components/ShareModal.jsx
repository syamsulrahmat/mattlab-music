import React, { useState, useEffect, useRef } from 'react';
import { X, Copy, Check, Share2, Sparkles, Globe, Loader2 } from 'lucide-react';
import { usePlayer } from '../context/PlayerContext';

export const ShareModal = ({ track, isOpen, onClose }) => {
  const { showToast } = usePlayer();
  const [shareData, setShareData] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [hasCopied, setHasCopied] = useState(false);
  const [error, setError] = useState(null);
  const lastFetchedTrackIdRef = useRef(null);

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

  // Data fetching effect (isolated from onClose and parent re-renders)
  useEffect(() => {
    if (!isOpen || !track?.id) {
      return;
    }

    // Reuse existing data if already loaded for this track to eliminate flickering
    if (lastFetchedTrackIdRef.current === track.id && shareData) {
      setIsLoading(false);
      return;
    }

    let isSubscribed = true;
    lastFetchedTrackIdRef.current = track.id;
    setIsLoading(true);
    setError(null);
    setHasCopied(false);

    fetch(`/api/share/tracks/${track.id}`, {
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
  }, [isOpen, track?.id]);

  if (!isOpen || !track) return null;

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
        showToast('🔗 Shareable link copied to clipboard!');
      }
      setTimeout(() => setHasCopied(false), 3000);
    } catch (err) {
      console.error('Copy failed:', err);
    }
  };

  const handleNativeShare = async () => {
    if (!fullShareUrl || !navigator?.share) return;
    try {
      await navigator.share({
        title: `${track.title} - ${track.artist_name || track.artist}`,
        text: `Listen to "${track.title}" by ${track.artist_name || track.artist} on MattLab Music`,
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
              <h2 className="text-base font-bold text-white">Share Song</h2>
              <p className="text-xs text-content-muted">Anyone with this link can listen without login</p>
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
          {/* Track Summary Card */}
          <div className="flex items-center gap-3.5 p-3 rounded-xl bg-surface-elevated border border-border-subtle">
            <img
              src={track.cover_url || (track.album_id ? `/api/covers/${track.album_id}` : '/api/covers/0')}
              alt={track.title}
              className="w-14 h-14 rounded-lg object-cover bg-surface-elevated2 shadow-sm shrink-0 border border-white/10"
              onError={(e) => {
                e.target.onerror = null;
                e.target.src = '/api/covers/0';
              }}
            />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 mb-0.5">
                <span className="text-[10px] font-bold uppercase tracking-wider text-purple-300 bg-purple-500/20 px-2 py-0.5 rounded-full border border-purple-500/30 flex items-center gap-1">
                  <Globe size={10} />
                  <span>Public Stream</span>
                </span>
                {track.file_format && (
                  <span className="text-[9px] font-semibold text-white/70 bg-white/10 px-1.5 py-0.2 rounded font-mono">
                    {track.file_format.toUpperCase()}
                  </span>
                )}
              </div>
              <p className="text-sm font-bold text-white truncate">{track.title}</p>
              <p className="text-xs text-content-secondary truncate mt-0.5">
                {track.artist_name || track.artist} {track.album_title ? `• ${track.album_title}` : ''}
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
            <div className="space-y-3">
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
                <p>• Recipients can play in full quality and scrub tracks.</p>
                <p>• Real-time lyrics and album art load automatically.</p>
                <p>• Generates rich social preview cards when pasted into chats.</p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
