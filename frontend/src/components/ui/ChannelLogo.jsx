// Original Meta Brand Resource Center assets; see public/brands/README.md.
// Decorative beside a written channel name, so screen readers hear it once.
export default function ChannelLogo({ channel, size = 30, tone = 'colour' }) {
  if (!['instagram', 'whatsapp'].includes(channel)) return null;
  const gradient = channel === 'instagram' && tone !== 'white';
  const imageSize = gradient ? size * 2 : size;
  return <img
    src={gradient ? '/brands/instagram.png' : `/brands/${channel}${tone === 'white' ? '-white' : ''}.svg`}
    alt=""
    aria-hidden="true"
    width={imageSize}
    height={imageSize}
    draggable="false"
    style={{ display: 'block', objectFit: 'contain', flexShrink: 0, borderRadius: gradient ? 14 : undefined }}
  />;
}
