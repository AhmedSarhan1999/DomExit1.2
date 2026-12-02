import React, { useState, useEffect } from 'react';
import { Building2 } from 'lucide-react';
import { resolveCdnUrl } from '../../utils/cdnUrl';

interface LotThumbnailProps {
  src?: string | null;
  images?: string[];
  photos?: string[];
  approvedImages?: string[];
  alt?: string;
  className?: string;
  fallbackClassName?: string;
}

export const LotThumbnail: React.FC<LotThumbnailProps> = ({
  src,
  images,
  photos,
  approvedImages,
  alt = 'Объект DomExit',
  className = 'w-full h-full object-cover',
  fallbackClassName = 'w-full h-full flex items-center justify-center bg-slate-100 text-slate-400',
}) => {
  const rawResolved =
    [src, approvedImages?.[0], images?.[0], photos?.[0]]
      .map((u) => String(u || '').trim())
      .find((u) => u.length > 0 && !u.includes('undefined')) || '';
  const resolved = resolveCdnUrl(rawResolved);

  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [resolved]);

  if (!resolved || failed) {
    return (
      <img
        src="/images/lot-placeholder.svg"
        alt={alt}
        loading="lazy"
        decoding="async"
        className={className}
        onError={(e) => {
          (e.currentTarget as HTMLImageElement).style.display = 'none';
        }}
      />
    );
  }

  return (
    <img
      src={resolved}
      alt={alt}
      loading="lazy"
      decoding="async"
      className={className}
      onError={() => setFailed(true)}
    />
  );
};
