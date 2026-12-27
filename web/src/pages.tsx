import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, rupees, setToken, signedIn, useLoad, type Cart, type Order, type Results } from './api';
import { DietMark, ResultCards } from './ui';
import type { Profile as ProfileData } from '../../src/domain/types';

type RecommendationData = {
  city: string;
  timezone: string;
  timeOfDay: string;
  weather: { city: string; temperatureC: number; condition: string } | null;
  weatherError: string | null;
  recommendations: Array<{ dish: { id: string; name: string; pricePaise: number; diet: string | null }; restaurant: { id: string; name: string }; reason: string }>;
};

type GroupView = {
  id: string; title: string; city: string; status: 'OPEN' | 'PLACED'; expiresAt: number; expired: boolean; isOwner: boolean;
  members: Array<{ memberId: number; displayName: string; isMe: boolean; isOwner: boolean }>;
  items: Array<{ dishId: string; name: string; qty: number; unitPricePaise: number; restaurantName: string; memberName: string; isMine: boolean }>;
  contributions: Array<{ memberId: number; displayName: string; itemCount: number; totalPaise: number; isMe: boolean; isOwner: boolean }>;
  totalPaise: number; orderIds: string[];
};
type GroupPreview = GroupView & {
  restaurants: Array<{ restaurantId: string; restaurantName: string; lines: Array<{ dishId: string; name: string; qty: number; unitPricePaise: number }>; totalPaise: number; contributors: Array<{ displayName: string; qty: number }> }>;
  address: string; confirmationId: string; expiresAt: number; requiresHighValueAck: boolean;
};

function GroupTicket({ group, preview, onClose }: { group: GroupView; preview: GroupPreview; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [ack, setAck] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { ref.current?.showModal(); }, []);
  const place = async () => {
    setBusy(true); setError('');
    try {
      await api(`/groups/${encodeURIComponent(group.id)}/orders`, {
        confirmationId: preview.confirmationId, acknowledgeHighValue: ack,
      });
      onClose(); location.hash = '#/orders';
    } catch (err) { setError((err as Error).message); setBusy(false); }
  };
  return <dialog ref={ref} className="ticket" onClose={onClose}>
    <h2>Review the group order</h2>
    <p>{group.title} · {group.members.length} people</p>
    {preview.restaurants.map((restaurant) => <section key={restaurant.restaurantId}>
      <h3>{restaurant.restaurantName}</h3>
      <ul>{restaurant.lines.map((line) => <li key={line.dishId}><span className="grow">{line.qty} × {line.name}</span><span>{rupees(line.qty * line.unitPricePaise)}</span></li>)}</ul>
      <p className="total"><span className="grow">Restaurant subtotal</span><span>{rupees(restaurant.totalPaise)}</span></p>
      <p className="muted">Added by {restaurant.contributors.map((contributor) => `${contributor.displayName} (${contributor.qty})`).join(', ')}</p>
    </section>)}
    <p className="total"><span className="grow">Total</span><span>{rupees(preview.totalPaise)}</span></p>
    <p className="muted">Delivering to {preview.address}. Only the group owner can place this order.</p>
    {preview.requiresHighValueAck && <label className="check"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
      At least one restaurant order is over ₹2,000 and I want to place it</label>}
    {error && <p className="error" role="alert">{error}</p>}
    <div className="row"><button onClick={() => void place()} disabled={busy || (preview.requiresHighValueAck && !ack)}>
      {busy ? 'Placing group order…' : 'Place group order'}</button><button className="quiet" onClick={onClose}>Go back</button></div>
  </dialog>;
}

export function GroupOrders({ groupId, inviteCode }: { groupId?: string; inviteCode?: string }) {
  const [groups, setGroups] = useState<GroupView[]>([]);
  const [group, setGroup] = useState<GroupView>();
  const [results, setResults] = useState<Results>();
  const [query, setQuery] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [title, setTitle] = useState('Food with friends');
  const [inviteUrl, setInviteUrl] = useState('');
  const [preview, setPreview] = useState<GroupPreview>();
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (inviteCode) { setGroup(undefined); return; }
    if (groupId) { setGroup(undefined); return; }
    setGroup(undefined); setInviteUrl('');
    void api<GroupView[]>('/groups').then(setGroups, (err) => setError((err as Error).message));
  }, [inviteCode, groupId]);
  useEffect(() => {
    if (!groupId) return;
    setGroup(undefined);
    let live = true;
    const load = () => api<GroupView>(`/groups/${encodeURIComponent(groupId)}`).then((value) => {
      if (live) { setGroup(value); setError(''); }
    }, (err) => { if (live) setError((err as Error).message); });
    void load();
    const timer = window.setInterval(() => { void load(); }, 3000);
    return () => { live = false; window.clearInterval(timer); };
  }, [groupId]);
  const share = async (code?: string, selectedGroup = group) => {
    if (!selectedGroup) return;
    let inviteCode_ = code;
    if (!inviteCode_) {
      try { inviteCode_ = (await api<{ inviteCode: string }>(`/groups/${encodeURIComponent(selectedGroup.id)}/invite`, {})).inviteCode; }
      catch (err) { setError((err as Error).message); return; }
    }
    const url = `${location.origin}${location.pathname}#/groups/join/${encodeURIComponent(inviteCode_)}`;
    setInviteUrl(url);
    try { await navigator.clipboard.writeText(url); setNote('Invitation link copied.'); }
    catch { setNote('Copy this invitation link to share it.'); }
  };
  const create = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); setError('');
    try {
      const created = await api<GroupView & { inviteCode: string }>('/groups', { title: title.trim() || undefined, displayName: displayName.trim() || 'Organizer' });
      setGroup(created); await share(created.inviteCode, created); location.hash = `#/groups/${created.id}`;
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  };
  const join = async (event: FormEvent) => {
    event.preventDefault(); if (!inviteCode) return;
    setBusy(true); setError('');
    try {
      const joined = await api<GroupView>('/groups/join', { inviteCode, displayName: displayName.trim() });
      setGroup(joined); location.hash = `#/groups/${joined.id}`;
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  };
  const search = async (event: FormEvent) => {
    event.preventDefault(); if (!group) return;
    setBusy(true); setError('');
    try { setResults(await api<Results>('/search', { query: query || undefined, city: group.city, limit: 10 })); }
    catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  };
  const updateItem = async (dishId: string, mode: 'add' | 'remove') => {
    if (!group) return;
    setError('');
    try {
      const updated = await api<GroupView>(`/groups/${encodeURIComponent(group.id)}/items`, { mode, dishId });
      setGroup(updated);
    } catch (err) { setError((err as Error).message); }
  };
  const review = async () => {
    if (!group) return;
    setError('');
    try { setPreview(await api<GroupPreview>(`/groups/${encodeURIComponent(group.id)}/preview`, {})); }
    catch (err) { setError((err as Error).message); }
  };
  const canEdit = group?.status === 'OPEN' && !group.expired;

  if (inviteCode && !group) return <main className="narrow">
    <p className="eyebrow">YOU'RE INVITED</p><h1>Join a Twiggy group order</h1>
    <p className="muted">Add your food to the shared cart. Your own profile's diet, allergy and budget rules still apply.</p>
    <form className="stack" onSubmit={(event) => void join(event)}>
      <label>Your name in this order<input value={displayName} maxLength={40} required onChange={(event) => setDisplayName(event.target.value)} /></label>
      {error && <p className="error" role="alert">{error}</p>}
      <button disabled={busy}>{busy ? 'Joining…' : 'Join group'}</button></form>
  </main>;

  if (!groupId && !group) return <main className="group-home">
    <p className="eyebrow">EAT BETTER TOGETHER</p><h1>Group orders</h1>
    <p className="muted">Share one cart with friends. Everyone adds their own food; the owner reviews and places the order.</p>
    <form className="card stack group-create" onSubmit={(event) => void create(event)}>
      <h2>Start a group</h2>
      <label>Group name<input value={title} maxLength={80} onChange={(event) => setTitle(event.target.value)} /></label>
      <label>Your name<input value={displayName} maxLength={40} required onChange={(event) => setDisplayName(event.target.value)} placeholder="Name friends will see" /></label>
      <button disabled={busy}>{busy ? 'Creating…' : 'Create group and share link'}</button>
    </form>
    {inviteUrl && <div className="card"><p>{note}</p><input aria-label="Group invitation link" readOnly value={inviteUrl} />
      <a href={`https://wa.me/?text=${encodeURIComponent(`Join my Twiggy Genie food order: ${inviteUrl}`)}`} target="_blank" rel="noreferrer">Share on WhatsApp</a></div>}
    {error && <p className="error" role="alert">{error}</p>}
    <section><h2>Your groups</h2>{groups.length === 0 ? <p className="muted">No group orders yet.</p> :
      groups.map((item) => <article className="card group-list-item" key={item.id}>
        <div className="grow"><h3>{item.title}</h3><p className="muted">{item.city} · {item.members.length} members · {rupees(item.totalPaise)}</p></div>
        <a className="button" href={`#/groups/${item.id}`}>Open</a>
      </article>)}</section>
  </main>;

  if (!group) return <main className="narrow">{error ? <p className="error" role="alert">{error}</p> : <p className="muted">Loading group…</p>}</main>;
  return <main className="group-page">
    <div className="group-heading"><div><p className="eyebrow">SHARED FOOD, ONE CHECKOUT</p><h1>{group.title}</h1>
      <p className="muted">{group.city} · {group.members.length} members · {group.status === 'PLACED' ? 'Order placed' : group.expired ? 'Invitation expired' : `Link expires ${new Date(group.expiresAt).toLocaleString()}`}</p></div>
      {group.isOwner && canEdit && <button className="quiet" onClick={() => void share()}>Copy invitation link</button>}
    </div>
    {inviteUrl && <div className="card invite-card"><div className="grow"><strong>{note || 'Share this group invitation'}</strong><input aria-label="Group invitation link" readOnly value={inviteUrl} /></div>
      <a href={`https://wa.me/?text=${encodeURIComponent(`Join my Twiggy Genie food order: ${inviteUrl}`)}`} target="_blank" rel="noreferrer">WhatsApp</a></div>}
    {note && !inviteUrl && <p className="muted" role="status">{note}</p>}
    {error && <p className="error" role="alert">{error}</p>}
    <div className="group-layout">
      <section className="card"><h2>Friends at the table</h2>
        <ul className="member-list">{group.members.map((member) => <li key={member.memberId}>
          <span className="member-avatar">{member.displayName.slice(0, 1).toUpperCase()}</span>
          <span className="grow">{member.displayName}{member.isMe ? ' (you)' : ''}{member.isOwner ? ' · organizer' : ''}</span>
        </li>)}</ul>
        <h2>Contributions</h2>{group.contributions.map((member) => <p className="contribution" key={member.memberId}>
          <span className="grow">{member.displayName}{member.isMe ? ' (you)' : ''}</span><span>{member.itemCount} items · {rupees(member.totalPaise)}</span>
        </p>)}
      </section>
      <section className="card group-cart"><h2>Shared cart</h2>
        {group.items.length === 0 ? <p className="muted">No food added yet. Search a dish below.</p> : <ul>{group.items.map((item, index) => <li key={`${item.dishId}:${item.memberName}:${index}`}>
          <span className="grow">{item.qty} × {item.name}<small className="muted">{item.restaurantName} · added by {item.memberName}</small></span>
          <span>{rupees(item.qty * item.unitPricePaise)}</span>
          {item.isMine && canEdit && <button className="link" onClick={() => void updateItem(item.dishId, 'remove')}>Remove</button>}
        </li>)}</ul>}
        <p className="total"><span className="grow">Shared total</span><span>{rupees(group.totalPaise)}</span></p>
        {group.isOwner && canEdit && <button onClick={() => void review()} disabled={!group.items.length}>Review and checkout</button>}
        {group.status === 'PLACED' && <p role="status">Group order placed. <a href="#/orders">Track the orders</a></p>}
      </section>
    </div>
    {canEdit && <section className="group-search"><h2>Add your food</h2><p className="muted">Items are checked against your own profile before they enter the shared cart.</p>
      <form className="row" onSubmit={(event) => void search(event)}>
        <input aria-label="Search dishes" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={`Search ${group.city} menus`} />
        <button disabled={busy}>{busy ? 'Searching…' : 'Search'}</button>
      </form>
      {results && <ResultCards results={results} onAdd={(dishId) => void updateItem(dishId, 'add')} />}
    </section>}
    {preview && <GroupTicket group={group} preview={preview} onClose={() => setPreview(undefined)} />}
    {!group.isOwner && <p className="muted">The organizer, {group.members.find((member) => member.isOwner)?.displayName}, will review and place the order.</p>}
  </main>;
}

function PersonalizedFood() {
  const [data, setData] = useState<RecommendationData>();
  const [city, setCity] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [added, setAdded] = useState('');
  const refresh = async (selectedCity = city) => {
    setBusy(true); setError(''); setNote('');
    const query = new URLSearchParams({ timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
    if (selectedCity.trim()) query.set('city', selectedCity.trim());
    try {
      const result = await api<RecommendationData>(`/recommendations?${query}`);
      setData(result); setCity(result.city);
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  };
  useEffect(() => { void refresh(''); }, []);
  const useLocation = () => {
    if (!navigator.geolocation) { setError('Location is not available in this browser. Enter your city instead.'); return; }
    navigator.geolocation.getCurrentPosition(async (position) => {
      try {
        const profile = await api<ProfileData>('/profile');
        await api('/profile', { ...profile, location: { lat: position.coords.latitude, lng: position.coords.longitude } }, 'PUT');
        await refresh(city);
        setNote('Using your device location for weather and delivery estimates.');
      } catch (err) { setError((err as Error).message); }
    }, (err) => setError(err.code === err.PERMISSION_DENIED
      ? 'Location permission was denied. Enter your city to see local recommendations.'
      : 'Could not read your location. Enter your city to see local recommendations.'));
  };
  const add = async (dishId: string, name: string) => {
    try {
      await api<Cart>('/cart', { mode: 'add', dishId });
      setAdded(name); setNote(`${name} added to your cart.`);
    } catch (err) { setError((err as Error).message); }
  };
  return <section className="personalized" aria-labelledby="personalized-title">
    <div className="personalized-heading">
      <div><p className="eyebrow">GENIE PICKS FOR YOU</p><h2 id="personalized-title">Good food, right now</h2>
        <p className="muted">Matched to the local time, your profile and live menu data.</p></div>
      {data?.weather ? <p className="weather-pill" aria-label={`Weather in ${data.weather.city}`}>
        {data.weather.condition} · {Math.round(data.weather.temperatureC)}°C · {data.weather.city}</p> : null}
    </div>
    {data && <p className="muted">{data.timeOfDay[0]?.toUpperCase() + data.timeOfDay.slice(1)} picks for {data.city || 'your city'}.</p>}
    {data?.weatherError && <p className="muted" role="status">Live weather unavailable: {data.weatherError} Time-based picks are still shown.</p>}
    {error && <p className="error" role="alert">{error}</p>}
    {note && <p role="status" className="muted">{note}{added && <> <a href="#/genie">Open your cart</a></>}</p>}
    <form className="row city-picker" onSubmit={(e) => { e.preventDefault(); void refresh(); }}>
      <label className="grow">City for local picks<input value={city} maxLength={80} onChange={(e) => setCity(e.target.value)} placeholder="Choose a city" /></label>
      <button disabled={busy}>{busy ? 'Updating…' : 'Update picks'}</button>
      <button type="button" className="quiet" onClick={useLocation}>Use my location</button>
    </form>
    {!data && !error && <p className="muted">Loading recommendations…</p>}
    {data?.recommendations.length === 0 && <p className="muted">No matching dishes in this city right now. Try another city or check Discover.</p>}
    <div className="cards recommendation-cards">{data?.recommendations.map(({ dish, restaurant, reason }) => <article className="card" key={dish.id}>
      <header><h3>{dish.name}</h3><p className="muted">{restaurant.name}</p></header>
      <p className="recommendation-reason">{reason}</p>
      <div className="row"><DietMark diet={dish.diet} /><strong className="grow">{rupees(dish.pricePaise)}</strong>
        <button className="quiet" onClick={() => void add(dish.id, dish.name)}>Add</button></div>
    </article>)}</div>
    <p className="muted weather-credit">Weather conditions use Open-Meteo current observations. No forecast is shown when live weather is unavailable.</p>
  </section>;
}

export function Landing() {
  const start = signedIn() ? '#/genie' : '#/signup';
  return <main className="landing">
    <section className="hero">
      <div><h1>Your cravings. Your AI. Your order.</h1>
        <p>Tell Genie what you want to eat. It searches the menus, respects what you can't have, and waits for your yes before ordering.</p>
        <div className="row"><a className="button" href={start}>Start ordering</a><a href="#/discover">Browse restaurants</a></div></div>
      <figure className="sample"><figcaption className="muted">An example request and what Genie takes from it</figcaption>
        <p className="said">Find me something spicy, vegetarian, under ₹300, without peanuts, within 30 minutes.</p>
        <ul><li><DietMark diet="veg" />Vegetarian only</li><li><i />Spice level 3 or more</li><li><i />Each dish ₹300 or less</li><li><i />Peanuts excluded</li><li><i />Delivery within 30 minutes</li></ul></figure>
    </section>
    {signedIn() && <PersonalizedFood />}
    <section><h2>How an order happens</h2>
      <ol className="steps"><li><h3>Set your preferences</h3><p>Tell Twiggy your diet, allergies and budget so recommendations fit you.</p></li>
        <li><h3>Tell Genie what you want</h3><p>Describe a craving, cuisine or meal in your own words.</p></li>
        <li><h3>Choose from real menu matches</h3><p>Review Genie’s results, adjust the cart and refine your request.</p></li>
        <li><h3>Review your order preview</h3><p>Check the items, total, delivery address and estimate before checkout.</p></li>
        <li><h3>Confirm and track your order</h3><p>Your order is placed only after you confirm, then follow its status.</p></li></ol></section>
    <footer className="muted">Twiggy Genie, a hackathon project. Order delivery is simulated.</footer>
  </main>;
}

export function Auth({ mode, returnTo }: { mode: 'login' | 'signup'; returnTo?: string }) {
  const [error, setError] = useState('');
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    try {
      const r = await api<{ token: string }>(`/auth/${mode}`, Object.fromEntries(new FormData(e.currentTarget)));
      setToken(r.token); location.hash = returnTo ?? (mode === 'signup' ? '#/profile' : '#/genie');
    } catch (err) { setError((err as Error).message); }
  };
  return <main className="narrow"><h1>{mode === 'signup' ? 'Create your account' : 'Log in'}</h1>
    <form className="stack" onSubmit={submit}>
      <label>Email<input name="email" type="email" required autoComplete="email" /></label>
      <label>Password (10 characters or more)<input name="password" type="password" required minLength={10} autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} /></label>
      {error && <p className="error" role="alert">{error}</p>}
      <button>{mode === 'signup' ? 'Create account' : 'Log in'}</button></form>
    <p>{mode === 'signup'
      ? <a href={`#/login${returnTo ? `?return=${encodeURIComponent(returnTo)}` : ''}`}>I already have an account</a>
      : <a href={`#/signup${returnTo ? `?return=${encodeURIComponent(returnTo)}` : ''}`}>Create an account</a>}</p></main>;
}

export function Discover() {
  const [results, setResults] = useState<Results>();
  const [note, setNote] = useState('');
  const [updatedCart, setUpdatedCart] = useState<Cart>();
  const search = async (form?: HTMLFormElement) => {
    const f = new FormData(form);
    const text = (k: string) => String(f.get(k) ?? '').trim() || undefined;
    const num = (k: string) => (text(k) ? Number(text(k)) : undefined);
    const price = num('price');
    try {
      setResults(await api<Results>('/search', { query: text('query'), cuisine: text('cuisine'), city: text('city'),
        vegetarianOnly: f.has('veg'), includeClosed: f.has('closed'), minRating: num('rating'), maxEtaMinutes: num('eta'),
        maxPricePaise: price === undefined ? undefined : Math.round(price * 100), limit: 30 }));
      setNote('');
    } catch (e) { setNote((e as Error).message); }
  };
  useEffect(() => { void search(); }, []);
  return <main><h1>Restaurants</h1>
    <form className="filters" onSubmit={(e) => { e.preventDefault(); void search(e.currentTarget); }}>
      <label>Dish or restaurant<input name="query" /></label><label>Cuisine<input name="cuisine" /></label><label>City<input name="city" placeholder="From your profile" /></label>
      <label>Max price, ₹<input name="price" type="number" min="1" /></label><label>Min rating<input name="rating" type="number" min="0" max="5" step="0.1" /></label>
      <label>Max delivery, min<input name="eta" type="number" min="1" /></label>
      <label className="check"><input type="checkbox" name="veg" />Vegetarian</label><label className="check"><input type="checkbox" name="closed" />Include closed</label>
      <button>Search</button></form>
    {note && <p className="error" role="status">{note}</p>}
    {updatedCart && <p className="muted" role="status">
      Cart updated: {updatedCart.lines.reduce((count, line) => count + line.qty, 0)} items across {updatedCart.restaurants.length} restaurant orders, total {rupees(updatedCart.totalPaise)}.
      {' '}<a href="#/genie">Open Genie to review your cart</a>
    </p>}
    {!results ? <p className="muted">Loading restaurants</p> : <ResultCards results={results} onAdd={(dishId) =>
      api<Cart>('/cart', { mode: 'add', dishId }).then((cart) => { setUpdatedCart(cart); setNote(''); }, (e) => setNote(e.message))} />}
  </main>;
}

const STAGES = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
const words = (s: string) => s[0] + s.slice(1).toLowerCase().replaceAll('_', ' ');
export function Orders({ selected }: { selected?: string }) {
  const { data, error, reload } = useLoad<Order[]>('/orders', 5000);
  const [note, setNote] = useState('');
  const sorted = data && [...data].sort((a, b) => Number(b.id === selected) - Number(a.id === selected));
  return <main><h1>Your orders</h1>
    {(error || note) && <p className="error" role="alert">{error || note}</p>}
    {!data && !error && <p className="muted">Loading orders</p>}
    {data?.length === 0 && <p>No orders yet. <a href="#/genie">Ask Genie for something.</a></p>}
    {sorted?.map((o) => <article className="card order" key={o.id}>
      <header><h2>{o.restaurantName}</h2><p className="muted">Order {o.id}, {new Date(o.placedAt).toLocaleString()}</p></header>
      {o.status === 'CANCELLED' ? <p className="error">Cancelled</p> :
        <ol className="tracker">{STAGES.map((s, i) => <li key={s} className={i <= STAGES.indexOf(o.status) ? 'done' : ''} aria-current={s === o.status ? 'step' : undefined}>{words(s)}</li>)}</ol>}
      <ul>{o.lines.map((l) => <li key={l.dishId}><span className="grow">{l.qty} × {l.name}</span><span>{rupees(l.qty * l.unitPricePaise)}</span></li>)}</ul>
      <p className="total"><span className="grow">Total</span><span>{rupees(o.totalPaise)}</span></p>
      {['PLACED', 'ACCEPTED'].includes(o.status) && <button className="quiet" onClick={() => api(`/orders/${o.id}/cancel`, {}).then(reload, (e) => setNote(e.message))}>Cancel order</button>}
    </article>)}</main>;
}

export function Profile() {
  const { data, error } = useLoad<ProfileData>('/profile');
  const [note, setNote] = useState('');
  const [spot, setSpot] = useState<ProfileData['location']>();
  if (!data) return <main className="narrow"><p className="muted">{error || 'Loading your profile'}</p></main>;
  const location_ = spot === undefined ? data.location : spot;
  const save = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const budget = String(f.get('budget') ?? '').trim();
    try {
      await api('/profile', { diet: f.get('diet'), allergens: String(f.get('allergens')).split(',').map((a) => a.trim()).filter(Boolean),
        city: f.get('city'), address: f.get('address'), defaultBudgetPaise: budget ? Math.round(Number(budget) * 100) : null, location: location_ }, 'PUT');
      setNote('Saved');
    } catch (err) { setNote((err as Error).message); }
  };
  return <main className="narrow"><h1>Profile and preferences</h1>
    <form className="stack" onSubmit={save}>
      <label>Diet<select name="diet" defaultValue={data.diet}><option value="none">No restriction</option><option value="vegetarian">Vegetarian</option><option value="jain">Jain</option><option value="vegan">Vegan</option><option value="eggetarian">Vegetarian and egg</option><option value="nonveg">Non-vegetarian</option></select></label>
      <label>Allergies, separated by commas<input name="allergens" defaultValue={data.allergens.join(', ')} /></label>
      <label>Default budget per order, ₹<input name="budget" type="number" min="0" defaultValue={data.defaultBudgetPaise === null ? '' : data.defaultBudgetPaise / 100} /></label>
      <label>City<input name="city" defaultValue={data.city} /></label>
      <label>Delivery address<textarea name="address" rows={3} maxLength={300} defaultValue={data.address} /></label>
      <button type="button" className="quiet" onClick={() => navigator.geolocation.getCurrentPosition(
        (p) => setSpot({ lat: p.coords.latitude, lng: p.coords.longitude }), () => setNote('Location was not shared, so there are no delivery estimates.'))}>
        {location_ ? 'Update my location' : 'Use my location for delivery estimates'}</button>
      {location_ && <p className="muted">Location set</p>}
      <button>Save preferences</button>{note && <p role="status">{note}</p>}</form>
    <p><a href="#/orders">Order history</a></p></main>;
}
