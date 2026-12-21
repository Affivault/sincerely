import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { platformQuery } from '../../lib/platform';
import { useAuth } from '../../context/AuthContext';
import { countEvent, useJourneyView } from '../../lib/conversion';
import { useSignInProviders } from '../../lib/oauthSignIn';
import { AuthShell } from '../../components/AuthShell';
import { OAuthButtons } from '../../components/auth/OAuthButtons';
import '../sincerely-landing.css';

export function SignupPage() {
  const { signUp, resendConfirmation } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  useJourneyView('signup');
  const providers = useSignInProviders();
  const [visible, show] = useState(false);
  const [error, fail] = useState('');
  const [seconds, wait] = useState(0);
  const [resent, setResent] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const [loading, setLoading] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [resending, setResending] = useState(false);
  const { data: platform } = useQuery(platformQuery);
  const mode = platform?.signups ?? 'open';

  const signupError = (message: string) => {
    if (/SIGNUPS_CLOSED|Database error saving new user/i.test(message)) {
      if (mode === 'invite') return 'Sign-ups are by invitation. Use the email address on your invitation.';
      if (mode === 'closed' || /SIGNUPS_CLOSED/i.test(message)) return 'Sign-ups are closed right now.';
      return 'We couldn’t save your account. Try again in a few minutes or contact hello@usesincerely.com.';
    }
    return message;
  };

  useEffect(() => {
    if (!seconds) return;
    const timer = window.setTimeout(() => wait(seconds - 1), 1000);
    return () => clearTimeout(timer);
  }, [seconds]);
  useEffect(() => { if (submitted) heading.current?.focus(); }, [submitted]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (loading || submitted || mode === 'closed') return;
    setLoading(true);
    fail('');
    countEvent('submit');
    try {
      const result = await signUp(email.trim(), password);
      if (result.error) {
        countEvent('error');
        fail(signupError(result.error.message));
        return;
      }
      setPassword('');
      show(false);
      wait(60);
      setSubmitted(true);
      countEvent('verify_prompt');
    } catch {
      countEvent('error');
      fail('We couldn’t reach Sincerely. Check your connection and try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleResend = async () => {
    if (resending || seconds) return;
    fail('');
    setResending(true);
    setResent(false);
    countEvent('resend');
    try {
      const result = await resendConfirmation(email.trim());
      if (result.error) fail(result.error.message);
      else { wait(60); setResent(true); }
    } catch {
      fail('Couldn’t request another link. Check your connection and try again.');
    } finally { setResending(false); }
  };

  const steps = [
    { n: '1', t: 'Connect your mailbox', d: 'Google, Microsoft or any SMTP server' },
    { n: '2', t: 'Add your contacts', d: 'Upload a CSV - the columns are matched for you' },
    { n: '3', t: 'Launch your campaign', d: 'Review your sequence and schedule your first email' },
  ];

  const brand = (
    <>
      <h1 className="md-auth__headline">
        Your first campaign,<br />
        step by step.
      </h1>
      <p className="md-auth__lede">
        After you verify your email, guided setup walks you through your first send.
      </p>
      <ol className="md-auth__steps">
        {steps.map((s) => (
          <li key={s.n} className="md-auth__step">
            <span className="md-auth__step-n">{s.n}</span>
            <span className="md-auth__step-body">
              <span className="md-auth__step-t">{s.t}</span>
              <span className="md-auth__step-d">{s.d}</span>
            </span>
          </li>
        ))}
      </ol>
    </>
  );


  return (
    <AuthShell brand={brand}>
      {error && <p role="alert" className="md-auth__notice">{error}</p>}
      {submitted ? (
        <>
          <h1 className="md-auth__form-h1" tabIndex={-1} ref={heading}>Check your email</h1>
          <p className="md-auth__form-sub" style={{overflowWrap:'anywhere'}}>
            Open the confirmation link sent to <strong>{email}</strong> to finish signing up.
            If it hasn’t arrived, check spam or request another link.
          </p>
          {resent && <p role="status">New link requested. Use the latest email.</p>}
          <button type="button" className="md-auth__submit" disabled={resending || seconds > 0} onClick={handleResend}>
            {resending ? 'Requesting…' : seconds ? `Resend in ${seconds}s` : 'Resend confirmation email'}
          </button>
          <button type="button" className="md-auth__notice-btn" disabled={resending}
            onClick={() => { setSubmitted(false); setResent(false); fail(''); }}>Change email</button>
        </>
      ) : <>
      <h1 className="md-auth__form-h1">{mode === 'closed' ? 'Signups are paused' : 'Create your account'}</h1>
      {mode !== 'closed' && <p className="md-auth__form-sub">Start free. No credit card required.</p>}
      {mode !== 'open' && (
        <p role="status" className="md-auth__form-sub" style={{ padding: '10px 12px', borderRadius: 10, background: 'rgba(245, 158, 11, 0.12)' }}>
          {mode === 'closed'
            ? 'Sign-ups are closed right now. If you already have an account, sign in.'
            : 'Sign-ups are by invitation right now. Use the address you were invited with.'}
        </p>
      )}

      {mode !== 'closed' && <>
      <OAuthButtons onError={signupError} onStart={countEvent} />

      {(providers.google || providers.azure) && <div className="md-auth__divider">or with email</div>}

      <form onSubmit={handleSubmit}>
        <div className="md-auth__field">
          <label htmlFor="email" className="md-auth__label">Work email</label>
          <input disabled={loading}
            id="email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            required
            className="md-auth__input"
          />
        </div>

        <div className="md-auth__field">
          <label htmlFor="password" className="md-auth__label">Password</label>
          <div style={{position:'relative'}}>
          <input disabled={loading} minLength={6} style={{paddingRight:72}}
            id="password"
            type={visible ? 'text' : 'password'}
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="At least 6 characters"
            required
            className="md-auth__input"
          />
          <button type="button" className="md-auth__link" style={{position:'absolute',right:12,top:0,height:'100%'}}
            aria-controls="password" onClick={() => show(!visible)}>{visible ? 'Hide' : 'Show'}</button>
          </div>
        </div>

        <button type="submit" disabled={loading} className="md-auth__submit">
          {loading ? 'Creating account…' : 'Create account'}
        </button>
      </form>

      <p className="md-auth__fine">
        By signing up, you agree to our{' '}
        <Link to="/terms">Terms</Link> and <Link to="/privacy">Privacy Policy</Link>.
      </p>

      </>}
      </>}
      <p className="md-auth__foot">
        Already have an account?{' '}
        <Link to="/login" className="md-auth__link">Sign in</Link>
      </p>
    </AuthShell>
  );
}
