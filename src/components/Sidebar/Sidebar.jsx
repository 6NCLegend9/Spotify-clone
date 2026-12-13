"use client";

import { useRef } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useSession } from "next-auth/react";
import {
  Disc as FiDisc,
  Heart as FiHeart,
  House as FiHome,
  Compass,
  ChartNoAxesColumn,
  AudioLines,
  Disc3,
  Settings as FiSettings,
  Users as FiUsers,
  ArrowRight,
  LibraryBig,
  Plus,
  Gamepad2 as MdSportsEsports,
  X as IoClose,
} from "lucide-react";


import { useNav } from "../Layout/AppShell";
import { useFocusTrap } from "@/hooks/useFocusTrap";
import Playlists from "./Playlists";
import { friendsIcon, mixIcon, yearIcon } from "../FeatureIcon";
import ItemMenu from "../ItemMenu";
import { requestJamOpen } from "@/utils/jam.mjs";

const Sidebar = () => {
  const { showNav, setShowNav, navModal, collapsed, toggleCollapsed } = useNav();
  const pathname = usePathname();
  const { data: session, status } = useSession();
  const sidebarRef = useRef(null);
  useFocusTrap({ enabled: Boolean(navModal), onClose: () => setShowNav(false), containerRef: sidebarRef });
  const close = () => setShowNav(false);
  const go = () => { close(); };
  const isActive = (href) => href === "/" ? pathname === "/" : pathname.startsWith(href);
  const sections = [
    ["Home", "/", FiHome],
    ["Discover", "/search", Compass],
    ["Top charts", "/youtube-playlist/top?title=Top%20charts", ChartNoAxesColumn],
    ["New releases", "/youtube-playlist/new?title=New%20releases", Disc3],
  ];
  const links = [
    ["Home", "/", FiHome],
    ["Your Library", "/library", FiDisc],
    ["Recently Played", "/recently-played", FiDisc],
    ["Liked Songs", "/library/liked", FiHeart],
    ["Kasa Mix", "/kasa-mix", mixIcon],
    ["Your Year", "/your-year", yearIcon],
    ["Following", "/following", FiUsers],
    ["Friends", "/friends", friendsIcon],
    ...(session?.user?.arcade === true ? [["Beat Arcade", "/arcade", MdSportsEsports]] : []),
    ["Settings", "/settings", FiSettings],
  ];
  return (
    <aside ref={sidebarRef} id="app-sidebar" className={`app-sidebar kasa-sidebar ${showNav ? "is-open" : ""} ${collapsed ? "is-collapsed" : ""}`} aria-label="Main menu" {...(navModal ? { role: "dialog", "aria-modal": true } : {})}>
      <nav aria-label="Primary" className="kasa-sidebar-nav">
        {sections.map(([label, href, Icon]) => {
          const active = isActive(href.split("?")[0]);
          return (
            <Link key={href} href={href} onClick={go} aria-label={label} title={collapsed ? label : undefined}
              aria-current={active ? "page" : undefined} className={"nav-link" + (active ? " is-active" : "")}>
              <Icon size={21} strokeWidth={1.9} aria-hidden="true" />
              {!collapsed && <span>{label}</span>}
              {active && !collapsed && <AudioLines size={17} aria-hidden="true" className="ml-auto" />}
            </Link>
          );
        })}
      </nav>
      <div className="sidebar-head"><div className="sidebar-brand">
        <button type="button" onClick={toggleCollapsed} className="sidebar-library-title" aria-expanded={!collapsed} aria-controls="sidebar-library-content" aria-label={collapsed ? "Expand your library" : "Collapse your library"} title="Your Library"><LibraryBig aria-hidden="true" size={24} />{!collapsed && <span>Your Library</span>}</button>
        <div className="sidebar-head-actions">
          <ItemMenu label="Create" actions={[
            { label: "Create playlist", onSelect: () => window.dispatchEvent(new Event("heykasa:create-playlist")) },
            { label: "Start a Jam", onSelect: () => status === "authenticated" ? requestJamOpen() : window.dispatchEvent(new Event("heykasa:open-create")) },
          ]}><Plus aria-hidden="true" size={22} /></ItemMenu>
          <Link href="/library" onClick={go} className="sidebar-toggle icon-btn non-phone-only-inline-flex" aria-label="Open full library" title="Open full library"><ArrowRight aria-hidden="true" size={20} /></Link>
          <button type="button" onClick={close} className="sidebar-toggle icon-btn phone-only-flex" aria-label="Close menu"><IoClose size="1em" aria-hidden="true" className="text-xl" /></button>
        </div>
      </div></div>
      <div id="sidebar-library-content" className="kasa-library-scroll">
        <Playlists compact={collapsed} />
        {!collapsed && <details className="kasa-sidebar-extra phone-only-block"><summary>More from HeyKasa</summary>
          <nav aria-label="Library and account">
            {links.filter(([, href]) => href !== "/").map(([label, href, Icon]) => (
              <Link key={href} href={href} onClick={go} aria-current={isActive(href) ? "page" : undefined} className={`nav-link ${isActive(href) ? "is-active" : ""}`}><Icon aria-hidden="true" className="text-lg shrink-0" /><span>{label}</span></Link>
            ))}
            {status === "unauthenticated" && <Link href="/signup" onClick={go} className="nav-link">Create account</Link>}
          </nav>
        </details>}
      </div>
    </aside>
  );
};
export default Sidebar;
