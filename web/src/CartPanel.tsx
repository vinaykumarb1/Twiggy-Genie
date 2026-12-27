import { useState } from 'react';
import { api, rupees, type Cart, type Menu, type Preview } from './api';

export function CartPanel({ cart, onChange, onPreview, onError }: {
  cart?: Cart; onChange: (body: object) => void; onPreview: (p: Preview) => void; onError: (m: string) => void;
}) {
  const [menu, setMenu] = useState<Menu>();
  if (!cart) return <p className="muted">Loading your cart</p>;
  if (!cart.lines.length) return <><h2>Your cart</h2><p className="muted">Empty. Ask Genie for a dish, or add one from Discover.</p></>;
  const run = (p: Promise<unknown>) => p.catch((e) => onError(e.message));
  return <>
    <h2>Your cart</h2>
    {cart.restaurants.map((restaurant) => <section key={restaurant.restaurantId}>
      <h3>{restaurant.restaurantName}</h3>
      <p className="muted">{restaurant.etaMinutes === null ? 'No delivery estimate' : `Delivery in about ${restaurant.etaMinutes} min`}</p>
      <button className="link" onClick={() => run(api<Menu>(`/restaurants/${encodeURIComponent(restaurant.restaurantId)}/menu`).then(setMenu))}>See menu</button>
      {menu?.restaurant.id === restaurant.restaurantId && <ul className="menu">{menu.dishes.map((d) => <li key={d.id}>
        <span className="grow">{d.name}<small className="muted">{d.blockedReasons[0] ?? rupees(d.pricePaise)}</small></span>
        <button className="quiet" disabled={d.blockedReasons.length > 0} onClick={() => onChange({ mode: 'add', dishId: d.id })}>Add</button></li>)}</ul>}
      <ul>{restaurant.lines.map((l) => <li key={l.dishId}>
        <span className="grow">{l.name}<small className="muted">{rupees(l.unitPricePaise)} each</small></span>
        <span className="stepper">
          <button aria-label={`One fewer ${l.name}`} onClick={() => onChange(l.qty > 1 ? { mode: 'set', dishId: l.dishId, quantity: l.qty - 1 } : { mode: 'remove', dishId: l.dishId })}>−</button>
          <output>{l.qty}</output>
          <button aria-label={`One more ${l.name}`} onClick={() => onChange({ mode: 'add', dishId: l.dishId })}>+</button></span>
        <button className="link" onClick={() => onChange({ mode: 'remove', dishId: l.dishId })}>Remove</button></li>)}</ul>
      <p className="total"><span className="grow">Restaurant subtotal</span><span>{rupees(restaurant.totalPaise)}</span></p>
      {restaurant.violations.map((v, i) => <p className="error" key={i}>{v.message}</p>)}
    </section>)}
    {cart.violations.map((v, i) => <p className="error" key={i}>{v.message}</p>)}
    <p className="total"><span className="grow">Total</span><span>{rupees(cart.totalPaise)}</span></p>
    <p className="muted">Checkout creates one order per restaurant. No delivery fee or tax is added.</p>
    {cart.budgetPaise !== null && <p className="muted">Budget per restaurant order: {rupees(cart.budgetPaise)}</p>}
    <button onClick={() => run(api<Preview>('/orders/preview', {}).then(onPreview))}>Review order</button>
    <button className="quiet" onClick={() => onChange({ mode: 'clear' })}>Clear cart</button>
  </>;
}
