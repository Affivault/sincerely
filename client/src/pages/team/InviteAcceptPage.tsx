import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { teamApi } from '../../api/team.api';
import { useAuth } from '../../context/AuthContext';
import { Spinner } from '../../components/ui/Spinner';
import { CheckCircle2, XCircle } from 'lucide-react';

export function InviteAcceptPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { user, loading } = useAuth();
  const token = searchParams.get('token');
  const [status, setStatus] = useState<'idle' | 'accepting' | 'success' | 'error'>('idle');
  const [error, setError] = useState('');
  // AuthContext resolves `user` from getSession() and onAuthStateChange
  // independently on mount, so a new (but logically identical) user object
  // reference can land twice. Guard on the user id, not the reference, so
  // the single-use invite token is only ever submitted once.
  const acceptedFor = useRef<string | null>(null);

  useEffect(() => {
    if (loading) return;
    if (!user) {
      // Store token in sessionStorage and redirect to login
      if (token) sessionStorage.setItem('invite_token', token);
      navigate('/login');
      return;
    }
    if (!token) {
      setStatus('error');
      setError('No invite token found in the URL.');
      return;
    }
    if (acceptedFor.current === user.id) return;
    acceptedFor.current = user.id;

    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    setStatus('accepting');
    teamApi.acceptInvite(token)
      .then(() => {
        if (cancelled) return;
        setStatus('success');
        timer = setTimeout(() => navigate('/team'), 2000);
      })
      .catch((err) => {
        if (cancelled) return;
        setStatus('error');
        setError(err.response?.data?.error || 'Failed to accept invite');
      });
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [user?.id, loading, token, navigate]);

  if (loading || status === 'idle' || status === 'accepting') {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--bg-base)]">
        <div className="text-center space-y-3">
          <Spinner size="lg" />
          <p className="text-strong text-[var(--text-secondary)]">Accepting invite…</p>
        </div>
      </div>
    );
  }

  if (status === 'success') {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--bg-base)]">
        <div className="text-center space-y-3">
          <CheckCircle2 className="h-12 w-12 text-emerald-500 mx-auto" />
          <h1 className="text-title font-semibold text-[var(--text-primary)]">Invite accepted!</h1>
          <p className="text-strong text-[var(--text-secondary)]">Redirecting to your team page…</p>
          <button
            onClick={() => navigate('/team')}
            className="mt-2 px-4 py-2 rounded-xl bg-[var(--indigo)] text-[var(--on-indigo)] text-strong font-semibold hover:opacity-90"
          >
            Go to team now
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-[var(--bg-base)]">
      <div className="text-center space-y-3">
        <XCircle className="h-12 w-12 text-red-500 mx-auto" />
        <h1 className="text-title font-semibold text-[var(--text-primary)]">Unable to accept invite</h1>
        <p className="text-strong text-[var(--text-secondary)]">{error}</p>
        <button
          onClick={() => navigate('/dashboard')}
          className="mt-4 px-4 py-2 rounded-xl bg-[var(--indigo)] text-[var(--on-indigo)] text-strong font-semibold hover:opacity-90"
        >
          Go to Dashboard
        </button>
      </div>
    </div>
  );
}
