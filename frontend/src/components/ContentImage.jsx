import { useEffect, useRef, useState } from 'react';
import { isPrivateContentUrl, resolveContentImage } from '../lib/content-image.js';

export default function ContentImage({ src, onError, ...props }) {
  const [resolved, setResolved] = useState(null);
  const element = useRef(null), errorHandler = useRef(onError);
  errorHandler.current = onError;
  const privateImage = isPrivateContentUrl(src);
  useEffect(() => {
    if (!privateImage) return;
    let active = true;
    const load = () => resolveContentImage(src).then(url => { if (active) setResolved({ src, url }); })
      .catch(() => { if (active) { setResolved({ src, url: null }); if (element.current) errorHandler.current?.({ currentTarget: element.current }); } });
    load();
    // Renew while this screen stays open rather than leaving an expired preview.
    const timer = setInterval(load, 45 * 60 * 1000);
    return () => { active = false; clearInterval(timer); };
  }, [src, privateImage]);
  const url = privateImage ? resolved?.src === src ? resolved.url : null : src;
  return <img {...props} ref={element} src={url || undefined} onError={onError} referrerPolicy="no-referrer" aria-busy={privateImage && resolved?.src !== src ? true : undefined}/>;
}
