// Render locally. Neither client data nor a public image URL is needed.
export async function milestoneArt(words) {
  const canvas = document.createElement('canvas');
  canvas.width = 1080;
  canvas.height = 1350;
  const c = canvas.getContext('2d');
  const styles = getComputedStyle(document.documentElement);
  const serif = styles.getPropertyValue('--font-display').trim() || 'Georgia, serif';
  const body = styles.getPropertyValue('--font-body').trim() || 'sans-serif';
  await Promise.allSettled(['italic 500 80px ' + serif, '500 40px ' + body, '600 40px ' + body].map(f => document.fonts.load(f)));
  const bg = c.createLinearGradient(0,0,1080,1350);
  bg.addColorStop(0, '#fff7ed'); bg.addColorStop(.58, '#f8e5e5'); bg.addColorStop(1, '#ecc0cc');
  c.fillStyle = bg;
  c.fillRect(0,0,1080,1350);
  function blossom(x,y,r,angle,solid) {
    c.save(); c.translate(x,y); c.rotate(angle);
    for (let i=0;i<5;i++) {
      c.rotate(2*Math.PI/5);
      c.beginPath(); c.ellipse(0,-r*.44,r*.36,r*.56,0,0,Math.PI*2);
      c.fillStyle = solid ? 'rgba(173,59,101,.67)' : 'rgba(213,116,143,.10)';
      c.fill();
      if (!solid) {
        c.lineWidth=1.3; c.strokeStyle='rgba(159,76,105,.28)'; c.stroke();
        for (let j=1;j<=8;j++) {
          c.beginPath(); c.ellipse(0,-r*.44,r*(.36-j*.024),r*(.56-j*.027),j*.022,0,Math.PI*2); c.stroke();
        }
      }
    }
    if (solid) { c.beginPath(); c.arc(0,0,r*.17,0,2*Math.PI); c.fillStyle='#d5ad64'; c.fill(); }
    c.restore();
  }
  blossom(1050,-62,480,.33,false); blossom(-60,1350,510,-.31,false);
  blossom(540,238,74,0,true);
  c.textAlign = 'center'; c.textBaseline = 'middle';
  function line(value,y,size,font,colour,width=936) {
    if (!value) return;
    do { c.font=font.replace('{}',size+'px'); size-=2; } while (size>20 && c.measureText(value).width>width);
    c.fillStyle=colour; c.fillText(value,540,y,width);
  }
  line(words.business || 'A salon milestone',379,41,'600 {} '+body,'#68374a',810);
  line(words.big,592,216,'italic 500 {} '+serif,'#842f52');
  line(words.label,766,61,'500 {} '+body,'#321d25');
  line(words.thanks,914,54,'italic 500 {} '+serif,'#64263f');
  line(words.when,1007,36,'500 {} '+body,'#684553');
  line('florrie.ai',1219,48,'500 {} '+serif,'#64263f');
  return new Promise((resolve,reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Image unavailable')), 'image/png'));
}
