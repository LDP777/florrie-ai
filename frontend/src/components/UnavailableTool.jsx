import { Link } from 'react-router-dom';
import PageHeader from './ui/PageHeader.jsx';
export default function UnavailableTool({ title, description, to, linkLabel }) {
  return <main className="page-shell" style={{ maxWidth: 520, padding: '20px 20px 110px', margin: '0 auto' }}><PageHeader title={title} /><p style={{ color: 'var(--text-muted)', lineHeight: 1.6 }}>{description}</p><Link className="fl-tap" to={to}>{linkLabel}</Link></main>;
}
