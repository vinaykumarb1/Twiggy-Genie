import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, chat, rupees, useLoad, type AgentEvent, type Cart, type Order, type Preview, type Results } from './api';
import { CartPanel } from './CartPanel';
import { ResultCards, Ticket } from './ui';

const PROMPTS = ['Something spicy and vegetarian under ₹300', 'No peanuts, delivered within 30 minutes', 'Make it two', 'Order now'];
const TOOL: Record<string, string> = { search_restaurants: 'Searched restaurants', get_menu: 'Read the menu', add_to_cart: 'Updated cart',
  view_cart: 'Checked cart', preview_order: 'Prepared preview', track_order: 'Tracked order' };

type RecognitionResult = { readonly 0: { readonly transcript: string }; readonly isFinal: boolean };
type RecognitionEvent = Event & { readonly results: ArrayLike<RecognitionResult> };
type RecognitionErrorEvent = Event & { readonly error: string };
type Recognition = {
  lang: string; interimResults: boolean;
  onresult: ((event: RecognitionEvent) => void) | null;
  onerror: ((event: RecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start(): void; stop(): void;
};
type RecognitionConstructor = new () => Recognition;
type SpeechWindow = Window & { SpeechRecognition?: RecognitionConstructor; webkitSpeechRecognition?: RecognitionConstructor };

export function Workspace() {
  const [events, setEvents] = useState<AgentEvent[]>([]);
  const [id, setId] = useState<string>();
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [voiceError, setVoiceError] = useState('');
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [muted, setMuted] = useState(false);
  const [voiceLanguage, setVoiceLanguage] = useState('hi-IN');
  const lastSpoken = useRef('');
  const recognition = useRef<Recognition | null>(null);
  const [preview, setPreview] = useState<Preview>();
  const [panel, setPanel] = useState<'chat' | 'history' | 'cart'>('chat');
  const history = useLoad<{ id: string; title: string }[]>('/conversations');
  const orders = useLoad<Order[]>('/orders');
  const cart = useLoad<Cart>('/cart');
  const end = useRef<HTMLDivElement>(null);
  const speechLanguage = useRef('en-IN');
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [events]);
  useEffect(() => () => {
    recognition.current?.stop();
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  }, []);

  const add = (e: AgentEvent) => setEvents((all) => {
    const last = all.at(-1);
    return e.type === 'text' && last?.type === 'text' ? [...all.slice(0, -1), { type: 'text', text: last.text + e.text }] : [...all, e];
  });
  const send = async (message: string) => {
    if (!message.trim() || busy) return;
    setBusy(true); setError(''); setDraft(''); setPanel('chat');
    add({ type: 'user', text: message });
    let reply = '';
    try {
      await chat(message, id, (e) => {
        if (e.type === 'conversation') setId(e.id);
        else {
          add(e);
          if (e.type === 'text') reply += e.text;
          if (e.type === 'cart') void cart.reload();
          if (e.type === 'preview') setPreview(e.preview as Preview);
        }
      });
    } catch (e) { setError((e as Error).message); setDraft(message); }
    if (reply.trim()) {
      lastSpoken.current = reply.trim();
      const hindi = /[\u0900-\u097f]|\b(?:bhai|mujhe|kuch|kya|chahiye|haan|nahi|aur|bina|kitna)\b/i.test(message);
      speechLanguage.current = hindi ? 'hi-IN' : 'en-IN';
      if (!muted && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined') {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(reply.trim());
        utterance.lang = speechLanguage.current;
        utterance.onstart = () => setSpeaking(true);
        utterance.onend = () => setSpeaking(false);
        utterance.onerror = () => { setSpeaking(false); setVoiceError('Speech playback failed. You can still read the reply.'); };
        window.speechSynthesis.speak(utterance);
      }
    }
    setBusy(false); void cart.reload(); void history.reload();
  };
  const change = (body: object) => { setError(''); api<Cart>('/cart', body).then(() => cart.reload(), (e) => setError(e.message)); };
  const toggleListening = () => {
    setVoiceError('');
    if (listening) { recognition.current?.stop(); setListening(false); return; }
    const speechWindow = window as SpeechWindow;
    const RecognitionApi = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
    if (!RecognitionApi) { setVoiceError('Voice input is not supported in this browser. Type your request instead.'); return; }
    const instance = new RecognitionApi();
    instance.lang = voiceLanguage;
    instance.interimResults = true;
    instance.onresult = (event) => {
      let transcript = '';
      for (let i = 0; i < event.results.length; i++) transcript += event.results[i]![0].transcript;
      setDraft(transcript.trim());
    };
    instance.onerror = (event) => {
      setListening(false);
      const message = {
        'not-allowed': 'Microphone access was blocked. Allow microphone access in your browser settings, or type your request.',
        'service-not-allowed': 'This browser blocked speech recognition. Check site privacy settings or type your request.',
        'no-speech': 'No speech was detected. Try again or type your request.',
        'audio-capture': 'No microphone was detected. Connect one or type your request.',
        network: 'The speech recognition service could not connect. Check your network and try again, or type your request.',
        aborted: 'Listening stopped. Tap Speak to try again, or type your request.',
        'language-not-supported': 'This browser does not support the selected speech language. Switch languages or type your request.',
      }[event.error] ?? 'Voice input stopped unexpectedly. Try again or type your request.';
      setVoiceError(message);
    };
    instance.onend = () => setListening(false);
    recognition.current = instance;
    try { instance.start(); setListening(true); }
    catch { setListening(false); setVoiceError('Could not start the microphone. Check browser permissions and try again.'); }
  };
  const replay = () => {
    if (!lastSpoken.current || !('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') return;
    setVoiceError('');
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(lastSpoken.current);
    utterance.lang = speechLanguage.current;
    utterance.onstart = () => setSpeaking(true);
    utterance.onend = () => setSpeaking(false);
    utterance.onerror = () => { setSpeaking(false); setVoiceError('Speech playback failed. You can still read the reply.'); };
    window.speechSynthesis.speak(utterance);
  };
  const stopSpeaking = () => { window.speechSynthesis.cancel(); setSpeaking(false); };
  const open = async (next?: string) => {
    if (busy) return;
    setError(''); setPanel('chat'); setId(next);
    setEvents(next ? (await api<{ transcript: AgentEvent[] }>(`/conversations/${next}`)).transcript : []);
  };

  return <div className="workspace" data-panel={panel}>
    <div className="tabs">{(['history', 'chat', 'cart'] as const).map((p) =>
      <button key={p} aria-pressed={panel === p} onClick={() => setPanel(p)}>{p === 'cart' && cart.data?.lines.length ? `Cart (${cart.data.lines.length})` : p[0]!.toUpperCase() + p.slice(1)}</button>)}</div>
    <aside className="history">
      <button onClick={() => open()}>New conversation</button>
      <h2>Conversations</h2>
      {history.data?.length === 0 && <p className="muted">None yet.</p>}
      <ul>{history.data?.map((c) => <li key={c.id}><button className="link" aria-current={c.id === id} onClick={() => open(c.id)}>{c.title}</button></li>)}</ul>
      <h2>Recent orders</h2>
      {orders.data?.length === 0 && <p className="muted">No orders yet.</p>}
      <ul>{orders.data?.slice(0, 4).map((o) => <li key={o.id}><a href={`#/orders/${o.id}`}>{o.restaurantName}, {rupees(o.totalPaise)}</a></li>)}</ul>
      <a href="#/profile">Profile and preferences</a>
    </aside>
    <section className="conversation" aria-label="Conversation with Genie">
      <div className="thread" aria-live="polite">
        {!events.length && <div className="empty"><h1>What are you craving?</h1><p className="muted">Say it the way you would to a friend: taste, budget, time and what to avoid.</p>
          <div className="chips">{PROMPTS.slice(0, 2).map((p) => <button className="quiet" key={p} onClick={() => send(p)}>{p}</button>)}</div></div>}
        {events.map((e, i) => {
          switch (e.type) {
            case 'user': return <p className="said" key={i}>{e.text}</p>;
            case 'text': return <p className="reply" key={i}>{e.text}</p>;
            case 'tool': return <p className={`trace ${e.ok ? '' : 'failed'}`} key={i}>{TOOL[e.name] ?? e.name}: {e.summary} ({e.ms} ms)</p>;
            case 'results': return <ResultCards key={i} results={e.results as Results} onAdd={(dishId) => change({ mode: 'add', dishId })} />;
            case 'preview': return <button className="quiet" key={i} onClick={() => setPreview(e.preview as Preview)}>Open order preview</button>;
            case 'error': return <p className="error" key={i} role="alert">{e.message}</p>;
            default: return null;
          }
        })}
        {busy && <p className="muted working">Genie is working</p>}
        <div ref={end} />
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); void send(draft); }}>
        {events.length > 0 && <div className="chips">{PROMPTS.slice(2).map((p) => <button type="button" className="quiet" key={p} disabled={busy} onClick={() => send(p)}>{p}</button>)}</div>}
        <div className="voice-controls">
          <button type="button" className="quiet" aria-pressed={listening} onClick={toggleListening}>
            {listening ? 'Stop listening' : '🎙 Speak'}
          </button>
          <label className="voice-language">Voice language
            <select value={voiceLanguage} onChange={(e) => setVoiceLanguage(e.target.value)}>
              <option value="hi-IN">Hindi / Hinglish</option><option value="en-IN">English</option>
            </select>
          </label>
          <button type="button" className="quiet" disabled={!('speechSynthesis' in window)} aria-pressed={muted}
            onClick={() => { setMuted((value) => !value); if (!muted) stopSpeaking(); }}>
            {muted ? 'Unmute voice' : 'Mute voice'}
          </button>
          <button type="button" className="quiet" disabled={!speaking} onClick={stopSpeaking}>Stop speech</button>
          <button type="button" className="quiet" disabled={!lastSpoken.current || !('speechSynthesis' in window) || muted} onClick={replay}>Replay</button>
        </div>
        {!('speechSynthesis' in window) && <p className="muted" role="status">Speech playback is not supported here; Genie replies are still available as text.</p>}
        {listening && <div className="voice-listening" role="status"><span className="voice-waveform" aria-hidden="true">{[1, 2, 3, 4, 5].map((n) => <i key={n} />)}</span>Listening — edit the transcript before sending.</div>}
        {voiceError && <p className="error" role="status">{voiceError}</p>}
        <div className="row"><input aria-label="Message Genie" value={draft} maxLength={1000} onChange={(e) => setDraft(e.target.value)} placeholder="Something spicy, no peanuts, under ₹300" />
          <button disabled={busy || !draft.trim()}>Send</button></div>
      </form>
    </section>
    <aside className="cart"><CartPanel cart={cart.data} onChange={change} onPreview={setPreview} onError={setError} />
      {cart.error && <p className="error">{cart.error}</p>}</aside>
    {preview && <Ticket preview={preview} onClose={() => { setPreview(undefined); void cart.reload(); void orders.reload(); }} />}
  </div>;
}
