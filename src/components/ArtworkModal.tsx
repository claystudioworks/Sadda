import { Art } from './common/Art';
import React from 'react';
import { FrameModal as Modal } from './ui/FrameModal';

export interface ArtworkModalDetail {
  title: string;
  coverUrl?: string;
  bgColor?: string;
  fallbackLetter?: string;
  isCollage?: boolean;
  collageCovers?: string[];
}

export interface ArtworkModalProps {
  data?: ArtworkModalDetail | null;
  onClose?: () => void;
}

export const ArtworkModal: React.FC<ArtworkModalProps> = ({ data, onClose }) => {
  const getHighResUrl = (url?: string) => {
    if (!url) return '';
    return url
      .replace(/=w\d+-h\d+-/, '=w1200-h1200-')
      .replace(/=s\d+-/, '=s1200-')
      .replace(/100x100bb/, '1000x1000bb')
      .replace(/300x300bb/, '1000x1000bb');
  };

  const handleClose = () => {
    if (onClose) onClose();
  };

  return (
    <Modal
      isOpen={!!data}
      onClose={handleClose}
      title={data?.title || 'Cover Artwork'}
      size="md"
      glass
    >
      <div className="flex flex-col items-center justify-center p-2 select-none">
        {data?.isCollage && data.collageCovers && data.collageCovers.length >= 4 ? (
          <div className="w-72 h-72 sm:w-96 sm:h-96 rounded-2xl overflow-hidden grid grid-cols-2 grid-rows-2 shadow-2xl border border-tint-strong shrink-0">
            {data.collageCovers.slice(0, 4).map((c, i) => (
              <Art key={i} src={getHighResUrl(c)} alt={`Cover ${i + 1}`} className="w-full h-full object-cover" />
            ))}
          </div>
        ) : data?.coverUrl ? (
          <Art
            src={getHighResUrl(data.coverUrl)}
            alt={data.title}
            className="w-72 h-72 sm:w-96 sm:h-96 rounded-2xl object-cover shadow-2xl border border-tint-strong shrink-0"
          />
        ) : (
          <div
            className={`w-72 h-72 sm:w-96 sm:h-96 rounded-2xl flex items-center justify-center font-semibold text-7xl shadow-2xl border border-tint-strong shrink-0 ${data?.bgColor ? '' : 'bg-surface-active'}`}
            style={{
              background: data?.bgColor || undefined,
              color: '#F5F4F0',
            }}
          >
            {data?.fallbackLetter || data?.title.slice(0, 1).toUpperCase()}
          </div>
        )}

      </div>
    </Modal>
  );
};
