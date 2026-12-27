import { X } from 'lucide-react';

interface ImageLightboxProps {
  src: string | null;
  alt?: string;
  onClose: () => void;
}

export function ImageLightbox({ src, alt = '原题大图预览', onClose }: ImageLightboxProps) {
  if (!src) return null;

  return (
    <div
      className="folio-lightbox fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="原题大图预览"
      onClick={onClose}
    >
      <button
        type="button"
        onClick={onClose}
        className="absolute right-4 top-4 rounded-full bg-[var(--surface-container)]/15 p-2 text-white backdrop-blur-xs hover:bg-[var(--surface-hover)]/25"
        aria-label="关闭预览"
      >
        <X className="h-6 w-6" />
      </button>
      <img
        src={src}
        alt={alt}
        className="max-h-[88dvh] max-w-[94vw] rounded-xl bg-[var(--surface-container)] object-contain shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      />
    </div>
  );
}
