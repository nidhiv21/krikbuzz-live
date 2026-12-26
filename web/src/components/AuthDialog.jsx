import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';

export default function AuthDialog({ onClose, onSession }) {
  const [mode, setMode] = useState('login');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const dialog = useRef(null);
  useEffect(() => { dialog.current.showModal(); }, []); // native modal: focus trap, Escape and focus return come with it

  async function submit(e) {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.currentTarget));
    setBusy(true);
    setError('');
    try { onSession(await api(`/auth/${mode}`, { method: 'POST', body })); }
    catch (err) { setError(err.message); setBusy(false); }
  }
  const signup = mode === 'signup';
  return (
    <dialog ref={dialog} onClose={onClose} aria-labelledby="auth-title" onClick={(e) => { if (e.target === dialog.current) dialog.current.close(); }}>
      <form onSubmit={submit}>
        <h2 id="auth-title">{signup ? 'Create an account' : 'Log in'}</h2>
        {signup && <label>Name<input name="name" required maxLength={40} autoComplete="nickname" /><small>Shown in chat and on the leaderboard</small></label>}
        <label>Email<input name="email" type="email" required autoComplete="email" /></label>
        <label>Password<input name="password" type="password" required minLength={signup ? 6 : 1} autoComplete={signup ? 'new-password' : 'current-password'} />{signup && <small>At least 6 characters</small>}</label>
        {error && <p role="alert" className="error">{error}</p>}
        <button type="submit" className="primary" disabled={busy}>{signup ? 'Create account' : 'Log in'}</button>
        <button type="button" className="link" onClick={() => { setMode(signup ? 'login' : 'signup'); setError(''); }}>{signup ? 'I already have an account' : 'New here? Create an account'}</button>
        <button type="button" className="link" onClick={() => dialog.current.close()}>Cancel</button>
      </form>
    </dialog>
  );
}
