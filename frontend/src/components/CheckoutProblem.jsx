import { useState } from 'react';
import { API_BASE } from '../lib/config.js';
import { supabase } from '../lib/supabase.js';
import Button from './ui/Button.jsx';

export default function CheckoutProblem({ problem, onClosed }) {
  const [closing, setClosing] = useState(false);
  const [error, setError] = useState('');
  const canClose = problem?.code === 'checkout_in_progress' && problem.canAbandon === true && problem.checkoutAttemptId;

  async function closePrevious() {
    setClosing(true);
    setError('');
    try {
      const { data } = await supabase.auth.getSession();
      if (!data.session) throw new Error('Sign in again to close the earlier checkout.');
      const response = await fetch(`${API_BASE}/api/billing/abandon-checkout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session.access_token}` },
        body: JSON.stringify({ checkoutAttemptId: problem.checkoutAttemptId }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || 'We couldn’t close the earlier checkout. Check its payment status and try again.');
      }
      onClosed();
    } catch (cause) {
      setError(cause.message || 'Couldn’t reach billing. Please try again.');
    } finally {
      setClosing(false);
    }
  }

  return <>
    <span role="alert">{typeof problem === 'string' ? problem : problem.error}</span>
    {canClose && <div>
      <Button variant="secondary" size="sm" disabled={closing} onClick={closePrevious}>
        {closing ? 'Closing checkout…' : 'Close earlier checkout'}
      </Button>
    </div>}
    {error && <p role="alert">{error}</p>}
  </>;
}
