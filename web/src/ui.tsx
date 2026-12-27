import { useEffect, useRef, useState } from 'react';
import { api, rupees, type Preview, type Results } from './api';

export function DietMark({ diet }: { diet: string | null }) {
  const label = diet === null ? 'Diet unknown' : { veg: 'Vegetarian', vegan: 'Vegan', egg: 'Contains egg', nonveg: 'Non-vegetarian' }[diet] ?? diet;
  return <span className={`mark ${diet ?? 'unknown'}`} role="img" aria-label={label} title={label} />;
}

export function ResultCards({ results, onAdd }: { results: Results; onAdd: (dishId: string) => void }) {
  if (!results.length) return <p className="muted">Nothing matched. Try a higher budget or fewer filters.</p>;
  return <div className="cards">{results.map(({ restaurant: r, dishes }) => (
    <article className="card" key={r.id}>
      <header><h3>{r.name}</h3>
        <p className="muted">{r.cuisines.join(', ')}. {r.rating === null ? 'Not rated' : `Rated ${r.rating}`}.
          {r.etaMinutes === null ? ' No delivery estimate.' : ` From ${r.etaMinutes} min.`}{!r.isOpen && ' Closed now.'}</p></header>
      <ul>{dishes.map((d) => (
        <li key={d.id}><DietMark diet={d.diet} /><span className="grow">{d.name}
          <small className="muted">{d.allergens === null ? 'Allergens not listed' : d.allergens.length ? `Contains ${d.allergens.join(', ')}` : 'No allergens declared'}
            {d.jainFriendly === true ? ' · Jain-friendly' : d.jainFriendly === null ? ' · Jain status unknown' : ''}
            {d.etaMinutes !== null && ` · ${d.etaMinutes} min`}</small></span>
          <span>{rupees(d.pricePaise)}</span>
          <button className="quiet" disabled={!r.isOpen} onClick={() => onAdd(d.id)} aria-label={`Add ${d.name}`}>Add</button></li>))}</ul>
    </article>))}</div>;
}

export function Ticket({ preview, onClose }: { preview: Preview; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [ack, setAck] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { ref.current?.showModal(); }, []);
  const confirm = async () => {
    setBusy(true);
    try {
      const placed = await api<{ orders: { id: string }[] }>('/orders', {
        confirmationId: preview.confirmationId, acknowledgeHighValue: ack,
      });
      onClose();
      location.hash = placed.orders.length === 1 ? `#/orders/${placed.orders[0]!.id}` : '#/orders';
    } catch (e) { setError((e as Error).message); setBusy(false); }
  };
  return <dialog ref={ref} className="ticket" onClose={onClose}>
    <h2>Check your order</h2>
    <p>Checkout creates one order per restaurant.</p>
    {preview.restaurants.map((restaurant) => <section key={restaurant.restaurantId}>
      <h3>{restaurant.restaurantName}</h3>
      <ul>{restaurant.lines.map((l) => <li key={l.dishId}><span className="grow">{l.qty} × {l.name}</span><span>{rupees(l.qty * l.unitPricePaise)}</span></li>)}</ul>
      <p className="total"><span className="grow">Restaurant subtotal</span><span>{rupees(restaurant.totalPaise)}</span></p>
    </section>)}
    <p className="total"><span className="grow">Total</span><span>{rupees(preview.totalPaise)}</span></p>
    <p className="muted">To {preview.address}. {preview.restaurants.length === 1 && preview.etaMinutes !== null && `About ${preview.etaMinutes} minutes. `}
      Confirm by {new Date(preview.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.</p>
    {preview.requiresHighValueAck && <label className="check"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
      At least one restaurant order is over ₹2,000 and I want to place it</label>}
    {error && <p className="error" role="alert">{error}</p>}
    <div className="row"><button onClick={confirm} disabled={busy || (preview.requiresHighValueAck && !ack)}>
      {busy ? 'Placing orders' : preview.restaurants.length > 1 ? 'Place all orders' : 'Place order'}</button>
      <button className="quiet" onClick={onClose}>Go back</button></div>
  </dialog>;
}
