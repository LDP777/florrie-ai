import { useEffect, useRef, useState } from 'react';
import { isPrivateContentUrl, resolveContentImage } from '../lib/content-image.js';

// Never render a saved bearer URL. Try a fresh preview and, if that fails,
// read the file with the salon session. Both routes enforce storage access.
function PrivateImage({ source, onError, ...props }) {
  const [url, setUrl] = useState(null);
  const element = useRef(null);
  const failed = useRef(onError);
  const imageError = useRef(null);
  failed.current = onError;

  useEffect(() => {
    let active = true,
      generation = 0,
      temporary = null,
      refreshedAt = 0;
    const release = () => {
      if (temporary) URL.revokeObjectURL(temporary);
      temporary = null;
    };
    const unavailable = () => {
      imageError.current = null;
      release();
      setUrl(null);
      if (element.current) failed.current?.({ currentTarget: element.current });
    };
    const download = async () => {
      const id = ++generation;
      imageError.current = null;
      try {
        const { downloadPrivatePhoto } = await import('../lib/storage.js');
        const blob = await downloadPrivatePhoto(source);
        if (!active || id !== generation) return;
        release();
        temporary = URL.createObjectURL(blob);
        imageError.current = unavailable;
        setUrl(temporary);
      } catch {
        if (active && id === generation) unavailable();
      }
    };
    const load = async () => {
      const id = ++generation;
      refreshedAt = Date.now();
      try {
        const signed = await resolveContentImage(source);
        if (!active || id !== generation) return;
        release();
        imageError.current = download;
        setUrl(signed);
      } catch {
        if (active && id === generation) download();
      }
    };
    const interval = 45 * 60 * 1000;
    const resume = () => {
      if (document.visibilityState === 'visible' && Date.now() - refreshedAt >= interval) load();
    };
    load();
    const timer = setInterval(load, interval);
    document.addEventListener('visibilitychange', resume);
    return () => {
      active = false;
      imageError.current = null;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', resume);
      release();
    };
  }, [source]);
  return (
    <img
      {...props}
      ref={element}
      src={url || undefined}
      aria-busy={!url || undefined}
      referrerPolicy="no-referrer"
      onError={url ? () => imageError.current?.() : undefined}
    />
  );
}

export default function ContentImage({ src, ...props }) {
  return isPrivateContentUrl(src) ? (
    <PrivateImage key={src} source={src} {...props} />
  ) : (
    <img {...props} src={src || undefined} referrerPolicy="no-referrer" />
  );
}
