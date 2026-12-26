import { useRef, useState } from 'react';
import { api } from '../api.js';

const EXAMPLES = ['Who is the top scorer?', 'Who has the most wickets?', 'What happened in the last over?', 'How many sixes have been hit?'];
const Recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition;

export default function Ask({ matchId, view }) {
  const [text, setText] = useState('');
  const [log, setLog] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [listening, setListening] = useState(false);
  const recognition = useRef(null);

  async function ask(question, aloud = false) {
    if (!question.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      const r = await api(`/matches/${matchId}/ask`, { method: 'POST', body: { question } });
      setLog((l) => [{ id: Date.now(), question, ...r }, ...l].slice(0, 20));
      setText('');
      if (aloud && 'speechSynthesis' in window) {
        const speech = new SpeechSynthesisUtterance(r.answer.replace(/(\d+)\/(\d+)/g, '$1 for $2').replace(/\*/g, ' not out'));
        speech.lang = 'en-IN';
        speechSynthesis.cancel();
        speechSynthesis.speak(speech);
      }
    } catch (err) { setError(err.message); }
    setBusy(false);
  }

  function listen() {
    if (listening) return recognition.current?.stop();
    const r = (recognition.current = new Recognition());
    r.lang = 'en-IN';
    r.interimResults = true;
    r.onresult = (e) => {
      const heard = e.results[0][0].transcript;
      setText(heard);
      if (e.results[0].isFinal) ask(heard, true);
    };
    r.onerror = (e) => setError({ 'not-allowed': 'The microphone is blocked. Allow it in your browser settings.', 'no-speech': "I didn't hear anything. Tap and try again.", network: 'Voice needs a connection. Type your question instead.' }[e.error] ?? 'Voice did not work. Type your question instead.');
    r.onend = () => setListening(false);
    setError('');
    try { r.start(); setListening(true); } catch { setError('Voice did not start. Type your question instead.'); }
  }

  return (
    <div className="ask">
      <form className="compose" onSubmit={(e) => { e.preventDefault(); ask(text); }}>
        <label className="sr-only" htmlFor="ask-text">Your question about this match</label>
        <input id="ask-text" value={text} maxLength={300} autoComplete="off" placeholder={listening ? 'Listening…' : 'Ask about this match'} onChange={(e) => setText(e.target.value)} />
        {Recognition && <button type="button" className="mic" aria-pressed={listening} onClick={listen}>{listening ? 'Stop' : 'Speak'}</button>}
        <button type="submit" disabled={!text.trim() || busy}>Ask</button>
      </form>
      {error && <p role="alert" className="error">{error}</p>}
      <div className="examples" role="group" aria-label="Example questions">
        {EXAMPLES.map((q) => <button key={q} type="button" disabled={busy || !view.state} onClick={() => ask(q)}>{q}</button>)}
      </div>
      <div aria-live="polite" aria-busy={busy}>
        {busy && <div className="skeleton" />}
        {log.map((r) => <article key={r.id} className={r.answered ? 'qa' : 'qa unsure'}><h3>{r.question}</h3><p>{r.answer}</p></article>)}
      </div>
      <p className="hint">Every number is counted from the stored balls of this game.</p>
    </div>
  );
}
