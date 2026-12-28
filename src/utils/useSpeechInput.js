import { useCallback, useEffect, useRef, useState } from 'react';

const SR = typeof window !== 'undefined'
  ? window.SpeechRecognition || window.webkitSpeechRecognition
  : null;

export const speechSupported = !!SR;

// Append dictated text to whatever is already in the field.
export const appendTranscript = (prev, text) => {
  const words = text.trim();
  return !words || !prev || /\s$/.test(prev) ? prev + words : `${prev} ${words}`;
};

// The last phrase arrives a moment after stop(). Give up waiting after this.
const STOP_WAIT_MS = 1500;

// Browser dictation, shared by the notes composer, the note modal and the
// time-block scheduler. `onTranscript` is called with each final phrase.
// `finish(action)` stops dictation and calls `onFinish(action)` once the last
// phrase is in — straight away if nothing is being dictated.
export function useSpeechInput(onTranscript, onFinish) {
  // 'stopping' is the gap between asking it to stop and the last phrase arriving.
  const [status, setStatus] = useState('idle'); // 'idle' | 'recording' | 'stopping'
  // Reported inline by the caller. alert() blocked the event loop and looked
  // like a different application inside an installed PWA.
  const [error, setError] = useState('');
  const recognitionRef = useRef(null);
  const stopTimer = useRef(null);
  const restartRef = useRef(false);
  const afterRef = useRef(null);
  const [finished, setFinished] = useState(0);

  // Held in a ref so the recognition handlers never close over a stale setter.
  const onTranscriptRef = useRef(onTranscript);
  const onFinishRef = useRef(onFinish);
  useEffect(() => { onTranscriptRef.current = onTranscript; onFinishRef.current = onFinish; });

  // Detach and stop on unmount so a live mic can't outlive the component.
  useEffect(() => () => {
    clearTimeout(stopTimer.current);
    const r = recognitionRef.current;
    recognitionRef.current = null;
    r?.stop();
    // Save was pressed and the page or dialog closed before the last phrase
    // arrived. Save what there is rather than nothing.
    const pending = afterRef.current;
    afterRef.current = null;
    if (pending) onFinishRef.current?.(pending.action);
  }, []);

  // Runs after the render that holds the last phrase, so onFinish sees it.
  useEffect(() => {
    const pending = afterRef.current;
    afterRef.current = null;
    if (pending) onFinishRef.current?.(pending.action);
  }, [finished]);

  const start = useCallback(function begin() {
    const recognition = new SR();
    recognition.continuous = true;
    // Unfinished words are kept only as a fallback, for a session that ends (the
    // wait ran out, the phone locked) before their final version arrives.
    recognition.interimResults = true;
    let unfinished = '';
    recognition.lang = 'en-US';
    // Events from a session that has been replaced are ignored throughout.
    const current = () => recognitionRef.current === recognition;
    const end = () => {
      if (!current()) return;
      clearTimeout(stopTimer.current);
      recognitionRef.current = null;
      if (unfinished) onTranscriptRef.current?.(unfinished);
      setStatus('idle');
      setFinished(n => n + 1);
      if (restartRef.current) { restartRef.current = false; begin(); }
    };
    recognition.onresult = (e) => {
      if (!current()) return;
      const results = Array.from(e.results);
      const words = (list) => list.map(r => r[0].transcript.trim()).filter(Boolean).join(' ');
      unfinished = words(results.filter(r => !r.isFinal));
      const transcript = words(results.slice(e.resultIndex).filter(r => r.isFinal));
      if (transcript) onTranscriptRef.current?.(transcript);
    };
    recognition.onend = end;
    recognition.onerror = (e) => {
      if (!current()) return;
      if (e.error === 'not-allowed') {
        setError('Microphone access was blocked. Allow it in your browser settings, then try again.');
      } else if (e.error !== 'aborted' && e.error !== 'no-speech') {
        setError('Dictation stopped unexpectedly. Try again.');
      }
      end();
    };
    recognition.forceEnd = end;
    recognitionRef.current = recognition;
    try {
      recognition.start();
    } catch {
      recognitionRef.current = null;
      setStatus('idle');
      setError('Dictation could not start. Try again.');
      return;
    }
    setStatus('recording');
  }, []);

  // Only once something is waiting on the last phrase. After a plain stop it is
  // welcome however late it arrives.
  const limitWait = useCallback(() => {
    clearTimeout(stopTimer.current);
    if (recognitionRef.current) stopTimer.current = setTimeout(recognitionRef.current.forceEnd, STOP_WAIT_MS);
  }, []);

  const stop = useCallback(() => {
    const r = recognitionRef.current;
    if (!r) return;
    setStatus('stopping');
    r.stop();
  }, []);

  const toggle = useCallback(() => {
    if (!SR) {
      setError('Voice input needs Chrome or Edge. You can still type the text.');
      return;
    }
    setError('');
    if (status === 'recording') stop();
    // Tapped again before the last session closed: start once it has.
    else if (status === 'stopping') {
      restartRef.current = !restartRef.current;
      if (restartRef.current) limitWait();
      else if (!afterRef.current) clearTimeout(stopTimer.current);
    } else start();
  }, [status, start, stop, limitWait]);

  const finish = useCallback((action) => {
    restartRef.current = false;
    if (!recognitionRef.current) { onFinishRef.current?.(action); return; }
    afterRef.current = { action };
    stop();
    limitWait();
  }, [stop, limitWait]);

  // Drops a finish that is still waiting, for Cancel and Delete.
  const cancel = useCallback(() => { afterRef.current = null; }, []);

  return { supported: speechSupported, recording: status === 'recording', toggle, finish, cancel, error };
}
