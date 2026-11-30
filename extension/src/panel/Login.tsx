import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import type { User } from '../../../web/projects/shared/src/api-types';
import { api, messageOf } from './api';
import { GuideOverlay } from './Guide';
import { InfoIcon, SettingsIcon, ShieldIcon } from './Icons';
import { Logo } from './Logo';
import { savedSignIn } from './saved-signin';
import { Settings } from './Settings';

export function Login({ onLogin }: { onLogin: (user: User) => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  /** Keep the username and password on this PC, so this screen comes up filled in (saved-signin.ts). */
  const [remember, setRemember] = useState(true);
  const signInButton = useRef<HTMLButtonElement>(null);
  /** Reader installations keep the sign-in in this browser, so the password is changed here too. */
  const [changing, setChanging] = useState(false);
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [settings, setSettings] = useState(false);
  const [server, setServer] = useState(api.base);
  const [guide, setGuide] = useState(false);
  const closeGuide = useCallback(() => setGuide(false), []);
  const local = api.mode === 'reader';

  /** Has the person typed in either box yet? Then the saved sign-in is not filled over it. */
  const typed = useRef(false);

  // The sign-in saved on this PC, filled in.
  useEffect(() => {
    let live = true;
    savedSignIn.load().then((saved) => {
      if (!live || !saved || typed.current) return;
      setUsername(saved.username);
      setPassword(saved.password);
      signInButton.current?.focus();
    });
    return () => { live = false; };
  }, []);

  function toggleRemember(on: boolean) {
    setRemember(on);
    if (!on) savedSignIn.forget();
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!username || !password) {
      setError('Enter your username and password');
      return;
    }
    if (changing && next !== again) {
      setError('The new password and its repeat are not the same');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const user = changing ? await api.changePassword(username, password, next) : await api.login(username, password);
      // Saved only once it worked, so a mistyped password is never filled in next time.
      if (remember) await savedSignIn.save({ username, password: changing ? next : password });
      else await savedSignIn.forget();
      onLogin(user);
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
    <form className="hero" onSubmit={submit}>
      <div className="hero-tools">
        <button className="btn-icon" type="button" onClick={() => setGuide(true)} title="How FillPilot works" aria-label="How FillPilot works">
          <InfoIcon />
        </button>
        <button className="btn-icon" type="button" onClick={() => setSettings((open) => !open)} title="Settings" aria-label="Settings" aria-expanded={settings}>
          <SettingsIcon />
        </button>
      </div>
      <div className="hero-brand">
        <Logo size={54} />
        <div>
          <div className="hero-name title-grad">FillPilot</div>
          <div className="muted small">From PDF to web form — you review, you submit</div>
        </div>
      </div>
      {settings && <Settings onClose={() => setSettings(false)} onServerChange={() => { setError(''); setServer(api.base); }} />}
      {error && <div className="msg msg-error">{error}</div>}
      <label className="field">
        <span>Username</span>
        <input className="input" value={username} onChange={(e) => { typed.current = true; setUsername(e.target.value); }} autoComplete="username" autoFocus />
      </label>
      <label className="field">
        <span>{changing ? 'Current password' : 'Password'}</span>
        <input className="input" type="password" value={password} onChange={(e) => { typed.current = true; setPassword(e.target.value); }} autoComplete="current-password" />
      </label>
      {changing && (
        <>
          <label className="field">
            <span>New password</span>
            <input className="input" type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" />
          </label>
          <label className="field">
            <span>New password again</span>
            <input className="input" type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" />
          </label>
        </>
      )}
      <label className="remember">
        <input type="checkbox" checked={remember} onChange={(e) => toggleRemember(e.target.checked)} />
        <span>Remember my username and password on this PC</span>
      </label>
      <button ref={signInButton} className="btn btn-primary btn-block" type="submit" disabled={busy}>
        {busy ? 'Please wait…' : changing ? 'Change password and sign in' : 'Sign in'}
      </button>
      {local && (
        <button className="btn btn-text btn-sm" type="button" onClick={() => { setChanging((v) => !v); setError(''); }}>
          {changing ? 'Back to sign in' : 'Change password'}
        </button>
      )}
      <div className="safe"><ShieldIcon size={14} /> Never saves or submits a form for you</div>
      <div className="muted small center-text">{local ? 'The sign-in is kept in this browser on this PC' : `Server: ${server}`}</div>
    </form>
    {guide && <GuideOverlay onClose={closeGuide} />}
    </>
  );
}
