import { lazy, Suspense, useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { House, IdCardLanyard, Folder, Activity, Settings, Menu, LogOut, RefreshCw, Search } from 'lucide-react';
import type { MarkdownDraft } from '../viewers/editor';
import { Brand } from '../app';
import { ApiError } from '../lib/api';
import { useSession } from '../lib/session';
import { useOverview } from '../lib/polling';
import { ThemeToggle } from '../lib/theme';
import { visibleText } from '../lib/review';
import { Button } from './ui/button';
import { Sheet, SheetContent, SheetTrigger } from './ui/sheet';
import { Skeleton } from './ui/skeleton';

const Palette = lazy(() => import('./palette'));
const navigation = [
 {path: '', title: 'Home', icon: House}, {path: 'files', title: 'Files', icon: Folder}, {path: 'agents', title: 'Agents', icon: IdCardLanyard},
 {path: 'activity', title: 'Activity', icon: Activity}, {path: 'settings', title: 'Settings', icon: Settings},
];
const secondary = {
 approvals: {parent: 'activity', title: 'Approvals'}, audit: {parent: 'activity', title: 'Audit log'},
 secrets: {parent: 'settings', title: 'Keys'}, policy: {parent: 'settings', title: 'Policy'},
};

export type DraftContext = {edit?: MarkdownDraft; setEdit: Dispatch<SetStateAction<MarkdownDraft | undefined>>};

export default function Shell() {
 const [edit, setEdit] = useState<MarkdownDraft>();
 useEffect(() => {
  if (!edit) return;
  const {buffer} = edit;
  function warn(event: BeforeUnloadEvent) {
   if (buffer.current.text !== buffer.current.original) event.preventDefault();
  }
  window.addEventListener('beforeunload', warn);
  return () => window.removeEventListener('beforeunload', warn);
 }, [edit]);
 const {signOut, keysEnabled} = useSession(), overview = useOverview(), location = useLocation();
 const [open, setOpen] = useState(false);
 const [searching, setSearching] = useState(false);
 useEffect(() => {
  const shortcut = (event: KeyboardEvent) => {
   if (event.isComposing || event.altKey || document.querySelector('[role=dialog],[role=alertdialog]')) return;
   const modified = event.metaKey || event.ctrlKey;
   const typing = (event.target as HTMLElement).closest('input,textarea,select,[contenteditable]');
   if ((modified && event.key.toLowerCase() === 'k') || (!modified && !typing && event.key === '/')) {
    event.preventDefault(); setSearching(true);
   }
  };
  document.addEventListener('keydown', shortcut);
  return () => document.removeEventListener('keydown', shortcut);
 }, []);
 const route = location.pathname.split('/')[1], subpage = secondary[route as keyof typeof secondary];
 const title = subpage?.title ?? navigation.find(item => route === item.path)?.title ?? 'Home';
 const pending = overview.data?.pending_count ?? 0;
 const paused = overview.error instanceof ApiError && overview.error.code === 'maintenance';
 const links = navigation.map(({path, title, icon: Icon}) =>
  <NavLink to={'/' + path} key={path} end={!path} className={({isActive}) => isActive || path === subpage?.parent ? 'active' : ''} onClick={() => setOpen(false)}>
   <Icon size={20} /><span>{title}</span>{path === 'activity' && pending > 0 && <span className="nav-badge" aria-label={pending + ' requests need you'}>{pending}</span>}
  </NavLink>);
 const nav = <><Brand />
  <button className="search-launch" aria-label="Search locker" aria-haspopup="dialog" onClick={() => setSearching(true)}>
   <Search size={16} />Search <kbd>⌘ K</kbd>
  </button><nav aria-label="Workspace">{links}</nav>
  <div className="sidebar-bottom"><ThemeToggle /><Button variant="ghost" onClick={signOut}><LogOut size={17} />Sign out</Button></div></>;
 return <Sheet open={open} onOpenChange={setOpen}><div className="workspace"><a className="skip" href="#main">Skip to content</a><aside className="sidebar">{nav}</aside><SheetContent>{nav}</SheetContent>
  <div className="workspace-content">
   <main id="main" className={'page' + (route ? '' : ' is-home')} tabIndex={-1}>
    <header className="page-heading">
     <SheetTrigger asChild><Button variant="ghost" className="mobile-menu" aria-label="Open navigation"><Menu size={20} /></Button></SheetTrigger>
     <h1>{title}</h1>
     {(route === 'activity' || route === 'audit') && (keysEnabled || pending > 0) && <Button asChild variant="outline" className={pending ? 'needs-you' : undefined}><Link to="/approvals">Needs you · {pending}</Link></Button>}
     {route === 'approvals' && <Button asChild variant="outline"><Link to="/audit">Audit log</Link></Button>}
     <Button className="mobile-menu search-trigger" variant="ghost" aria-label="Search locker" aria-haspopup="dialog" onClick={() => setSearching(true)}><Search size={20} /></Button>
     <Button variant="ghost" aria-label="Refresh now" title={overview.dataUpdatedAt ? 'Last refreshed ' + new Date(overview.dataUpdatedAt).toLocaleTimeString() : 'Refresh now'} disabled={overview.isFetching} onClick={() => void overview.refetch()}><RefreshCw size={16} /></Button>
    </header>
    <div className="workspace-warnings">
     {overview.stale && !paused && <p id="stale" role="status" className="warning">Activity is stale. Last refresh failed. Showing the last successful data.</p>}
     {overview.data?.warnings.map(warning => <p className="warning" key={warning}>{visibleText(warning)}</p>)}
    </div>
    <Suspense fallback={<Skeleton />}><Outlet context={{edit, setEdit, overview: overview.data, visible: overview.visible, paused}} /></Suspense>
   </main>
   <nav className="tabbar" aria-label="Main">{links}</nav>
  </div>
 </div>
 {searching && <Suspense fallback={null}><Palette close={() => setSearching(false)} /></Suspense>}
 </Sheet>;
}
