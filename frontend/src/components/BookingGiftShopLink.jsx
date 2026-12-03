import { useEffect, useState } from 'react';
import { API_BASE } from '../lib/config.js';
export default function BookingGiftShopLink({ slug }) {
  const [open, setOpen] = useState(false);
  useEffect(() => { const controller = new AbortController(); setOpen(false); fetch(`${API_BASE}/api/voucher-commerce/public/${encodeURIComponent(slug)}`, { signal: controller.signal }).then(response => response.ok ? response.json() : null).then(data => { if (!controller.signal.aborted) setOpen(data?.available === true); }).catch(() => {}); return () => controller.abort(); }, [slug]);
  return open ? <p style={{textAlign:'center',fontSize:13,margin:'24px 0'}}><a href={`/gift-vouchers/${encodeURIComponent(slug)}`} style={{color:'var(--accent,#92405e)',textUnderlineOffset:4}}>Treat someone special · Buy a gift voucher</a></p> : null;
}
