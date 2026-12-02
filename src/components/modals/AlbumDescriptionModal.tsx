import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { SFSymbol } from '../icons/SFSymbol';

interface AlbumDescriptionModalProps {
  isOpen: boolean;
  onClose: () => void;
  albumName: string;
  artistName: string;
  releaseYear?: string;
  description: string;
  label?: string;
  copyright?: string;
  releaseDate?: string;
}

export const AlbumDescriptionModal: React.FC<AlbumDescriptionModalProps> = ({
  isOpen,
  onClose,
  albumName,
  artistName,
  releaseYear,
  description,
  label,
  copyright,
  releaseDate,
}) => {
  // Close on Escape key
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen || typeof document === 'undefined') return null;

  // Split description text into clean paragraphs
  const paragraphs = description
    .split(/\n\s*\n|\n/)
    .map((p) => p.trim())
    .filter(Boolean);

  return createPortal(
    <div
      className="fixed inset-0 z-modal flex items-center justify-center p-4 sm:p-6 bg-black/75 backdrop-blur-md animate-fade-in select-none"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-xl md:max-w-2xl max-h-[85vh] flex flex-col bg-canvas text-ink border border-tint-strong rounded-2xl shadow-overlay overflow-hidden animate-center-expand select-none"
        style={{
          boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.8), 0 0 0 1px rgba(255, 255, 255, 0.08)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Apple Style Circular Close Button */}
        <button
          type="button"
          onClick={onClose}
          className="absolute right-4 top-4 z-20 w-8 h-8 rounded-full bg-tint hover:bg-tint-strong active:scale-95 flex items-center justify-center text-ink-muted hover:text-ink transition cursor-pointer border-0"
          title="Close"
        >
          <SFSymbol name="xmark" className="w-3.5 h-3.5 fill-current" />
        </button>

        {/* Modal Header */}
        <div className="pt-7 pb-3 px-6 sm:px-8 shrink-0">
          <h2 className="text-2xl sm:text-3xl font-semibold text-ink tracking-tight leading-tight pe-8">
            {albumName}
          </h2>
          <p className="text-sm sm:text-base text-ink-muted font-medium mt-1">
            {artistName}
            {releaseYear ? ` · ${releaseYear}` : ''}
          </p>
        </div>

        {/* Scrollable Editorial Body */}
        <div className="flex-1 overflow-y-auto px-6 sm:px-8 py-3 space-y-4 text-sm-plus sm:text-base text-ink-muted leading-[1.7] custom-scrollbar">
          {paragraphs.length > 0 ? (
            paragraphs.map((p, idx) => (
              <p key={idx} className="whitespace-pre-line">
                {p}
              </p>
            ))
          ) : (
            <p className="text-ink-muted italic">No description</p>
          )}

          {/* Footer Metadata */}
          {(label || copyright || releaseDate) && (
            <div className="release-meta pt-6 mt-6 border-t border-tint space-y-1">
              {releaseDate && <p className="date">Released: {releaseDate}</p>}
              {label && <p>Label: {label}</p>}
              {copyright && <p>{copyright}</p>}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};
