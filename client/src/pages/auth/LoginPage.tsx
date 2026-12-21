import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import toast from 'react-hot-toast';
import { AuthShell } from '../../components/AuthShell';
import { OAuthButtons } from '../../components/auth/OAuthButtons';
import { takeOAuthError, rememberSignIn } from '../../lib/oauthSignIn';
import '../sincerely-landing.css';
import './access.css';
import { takeSignupRefusal } from '../../lib/platform';

const SUSPENDED = 'This account has been suspended. Contact Sincerely support if you think this is a mistake.';

export function LoginPage() {
  const { signIn } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [visible, setVisible] = useState(false);
  const [loading, setLoading] = useState(false);

  // Sent here because the account was suspended mid-session.
  useEffect(() => {
    try {
      if (sessionStorage.getItem('sincerely:suspended')) {
        sessionStorage.removeItem('sincerely:suspended');
        toast.error(SUSPENDED, { duration: 8000 });
      }
    } catch { /* storage blocked */ }
    if (takeSignupRefusal()) toast.error('We couldn’t create your account. Check your invitation if you have one, or try again later.', { duration: 8000 });
    // A Google or Microsoft sign-in that came back with an error.
    const oauth = takeOAuthError();
    if (oauth) toast.error(oauth, { duration: 8000 });
  }, []);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (loading) return;
    setLoading(true);
    const { error } = await signIn(email.trim(), password);
    if (!error) rememberSignIn('email');
    if (error) {
      // Network-level failures aren't the user's fault — send them to the
      // self-diagnostics page instead of showing a cryptic fetch error.
      const isConnectionProblem = /fetch|network|load failed|connection/i.test(error.message);
      toast.error(
        isConnectionProblem
          ? 'Connection problem — visit usesincerely.com/status to see what\'s wrong.'
          : /banned/i.test(error.message) ? SUSPENDED : error.message,
        { duration: 6000 },
      );
    }
    setLoading(false);
  };

  return (
    <AuthShell>
      <h1 className="md-auth__form-h1">Welcome back</h1>
      <p className="md-auth__form-sub">Sign in to your Sincerely workspace.</p>

      <OAuthButtons />

      <div className="md-auth__divider">or with email</div>

      <form onSubmit={handleSubmit}>
        <div className="md-auth__field">
          <label htmlFor="email" className="md-auth__label">Email address</label>
          <input
            id="email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@company.com"
            required
            className="md-auth__input"
          />
        </div>

        <div className="md-auth__field">
          <label htmlFor="password" className="md-auth__label">
            <span>Password</span>
            <Link to="/forgot-password" className="md-auth__link" style={{ fontSize: 12 }}>Forgot password?</Link>
          </label>
          <div className="password">
          <input
            id="password"
            type={visible ? 'text' : 'password'}
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Enter your password"
            required
            className="md-auth__input"
          />
          <button type="button" className="md-auth__link" onClick={() => setVisible(v => !v)}>{visible ? 'Hide' : 'Show'}</button>
          </div>
        </div>

        <button type="submit" disabled={loading} className="md-auth__submit">
          {loading ? 'Signing in…' : 'Sign in'}
        </button>
      </form>

      <p className="md-auth__foot">
        New to Sincerely?{' '}
        <Link to="/signup" className="md-auth__link">Create a free account</Link>
      </p>
    </AuthShell>
  );
}
