import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/bricolage-grotesque';
import '@fontsource-variable/instrument-sans';
import './styles.css';
import { api, setToken, signedIn } from './api';
import { Auth, Discover, GroupOrders, Landing, Orders, Profile } from './pages';
import { Workspace } from './Workspace';

function App() {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const on = () => { setHash(location.hash); scrollTo(0, 0); };
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  const [route = '', search = ''] = hash.replace(/^#/, '').split('?', 2);
  const [page = '', id, action] = route.split('/').filter(Boolean);
  const query = new URLSearchParams(search);
  const target = query.get('return');
  const returnTo = target?.startsWith('#/') && !target.startsWith('#//') ? target : undefined;
  const logout = () => void api('/auth/logout', {}).catch(() => {}).finally(() => { setToken(null); location.hash = '#/'; });
  const view = () => {
    if (page === 'login' || page === 'signup') return <Auth key={page} mode={page} returnTo={returnTo} />;
    if (!page) return <Landing />;
    if (!signedIn()) return <Auth mode="login" returnTo={`#${route}${search ? `?${search}` : ''}`} />;
    if (page === 'groups') return action && id === 'join'
      ? <GroupOrders inviteCode={action} />
      : <GroupOrders groupId={id} />;
    if (page === 'genie') return <Workspace />;
    if (page === 'discover') return <Discover />;
    if (page === 'orders') return <Orders selected={id} />;
    if (page === 'profile') return <Profile />;
    return <Landing />;
  };
  return <>
    <nav aria-label="Main"><a className="brand" href="#/">Twiggy Genie</a>
      {signedIn() ? <><a href="#/genie">Genie</a><a href="#/discover">Discover</a><a href="#/groups">Groups</a><a href="#/orders">Orders</a><a href="#/profile">Profile</a><button className="link" onClick={logout}>Log out</button></>
        : <><a href="#/login">Log in</a><a href="#/signup">Sign up</a></>}</nav>
    {view()}
  </>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
